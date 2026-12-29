// Stellar testnet engine on OpenZeppelin's stellar-confidential v0.8.0, through
// stellar-confidential-token-sdk (github:brozorec/stellar-confidential-token-sdk).
//
// The SDK is an optional git dependency, loaded lazily so the console still runs
// in sim mode without it. Written against the SDK source at commit aad1706. Its
// surface is typed loosely because the package may not be installed.
// See README → "Testnet mode".
//
// Openings: each account's StateEngine keeps its spendable/receiving openings in a
// JSON store under data/testnet/. Losing that file means you can't build the
// next proof, so it's part of the encrypted opening backup.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { toHex } from '../../shared/encoding.ts';
import { verifyOpening } from '../../shared/pedersen.ts';
import type { AccountRef, ConfidentialBalance, LedgerEvent, SettlementEngine, TransferResult, TxResult } from './types.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sdk = any;

export interface TestnetConfig {
  rpcUrl: string;
  horizonUrl: string;
  networkPassphrase: string;
  contracts: { token: string; verifier: string; auditor: string };
  auditorId: number;
  dataDir: string;
}

/** Our own token and auditor registry, written by scripts/deploy-testnet.ts. */
export interface Deployment {
  token: string;
  verifier: string;
  auditor: string;
  auditorId: number;
  /** Protocol auditor key: opens every amount on this token. Never publish it. */
  auditorSecret: string;
  deployer: { address: string; secret: string };
}
export const deploymentFile = (dataDir: string) => join(dataDir, 'testnet-deployment.json');

/**
 * Uses our own deployment when there is one. Otherwise falls back to the SDK author's
 * public demo token, whose protocol auditor secret is public: amounts there are NOT private.
 */
export function defaultTestnetConfig(dataDir: string): TestnetConfig {
  const file = deploymentFile(dataDir);
  const own = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Deployment) : null;
  if (!own) console.warn('No own deployment found: using the public demo token, where amounts are not private. Run `pnpm deploy:testnet` first.');
  return {
    rpcUrl: process.env.LL_RPC_URL ?? 'https://soroban-testnet.stellar.org',
    horizonUrl: process.env.LL_HORIZON_URL ?? 'https://horizon-testnet.stellar.org',
    networkPassphrase: Networks.TESTNET,
    contracts: {
      token: own?.token ?? 'CA642WUED6PACAQGVKSXND3DRSXGR7DP2L7TRHZORPWEPNRVGGN4L4ED',
      verifier: own?.verifier ?? 'CAN45PFA5CVUCU3JB77IE2JNWNTRCDWMRNG55U452L3N2IOCAGOLTUVQ',
      auditor: own?.auditor ?? 'CBQZRK72Y6KJ5DR4CUHKLHMHIKBMOZNSYTWHRUQPEXA35PRCBMSPBZTW',
    },
    auditorId: own?.auditorId ?? 0,
    dataDir,
  };
}

const SDK_SPEC = 'stellar-confidential-token-sdk';

export async function loadSdk(): Promise<{ sdk: Sdk; artifacts: Sdk; jsonStore: Sdk }> {
  try {
    const [sdk, artifacts, jsonStore] = await Promise.all([
      import(SDK_SPEC),
      import(`${SDK_SPEC}/proving/artifacts`),
      import(`${SDK_SPEC}/state/json-store`),
    ]);
    return { sdk, artifacts, jsonStore };
  } catch (e) {
    throw new Error(
      `Testnet mode needs the confidential token SDK. Install it with:\n` +
        `  pnpm sdk:install\n(${(e as Error).message})`,
    );
  }
}

interface Party {
  address: string;
  keys: Sdk;
  signer: Sdk;
  store: Sdk;
  engine: Sdk;
}

export class TestnetEngine implements SettlementEngine {
  readonly name = 'testnet' as const;
  readonly networkLabel = 'Stellar testnet · stellar-confidential 0.8.0';
  private client: Sdk;
  readonly token: string;
  private startLedger = 0;
  private oldestLedger = 0;
  private parties = new Map<string, Party>();
  private kAud: Sdk;

  private constructor(private cfg: TestnetConfig, private m: { sdk: Sdk; artifacts: Sdk; jsonStore: Sdk }) {
    this.token = cfg.contracts.token;
    mkdirSync(join(cfg.dataDir, 'testnet'), { recursive: true, mode: 0o700 });
    this.client = new m.sdk.ChainClient({ rpcUrl: cfg.rpcUrl, networkPassphrase: cfg.networkPassphrase, contracts: cfg.contracts });
  }

  static async create(cfg: TestnetConfig) {
    const e = new TestnetEngine(cfg, await loadSdk());
    e.kAud = await e.client.auditorKey(cfg.auditorId);
    e.startLedger = e.oldestLedger = await e.client.latestLedger();
    return e;
  }

  explorer(txHash: string) {
    return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
  }

  private tx(r: Sdk): TxResult {
    const txHash: string = r?.txHash ?? r?.hash ?? String(r);
    return { txHash, ledger: r?.ledger, explorerUrl: this.explorer(txHash) };
  }

  /**
   * SEP-53 signer-root key derivation. Same Stellar key gives the same confidential
   * keys on any machine, which makes them recoverable. The SDK leaves three duties
   * to the caller, done here: verify the signature, derive it twice and compare,
   * never persist the root.
   */
  private deriveKeys(kp: Keypair) {
    const { sdk } = this.m;
    const msg = sdk.sep53Payload(sdk.skSigningMessage(this.cfg.contracts.token, kp.publicKey()));
    const sig1 = kp.sign(Buffer.from(msg));
    const sig2 = kp.sign(Buffer.from(msg));
    if (!kp.verify(Buffer.from(msg), sig1)) throw new Error('signer root: signature does not verify');
    if (!Buffer.from(sig1).equals(Buffer.from(sig2))) throw new Error('signer root: non-deterministic signature');
    const { sk, addrF } = sdk.deriveSk(new Uint8Array(sig1), this.cfg.contracts.token, kp.publicKey());
    sig1.fill(0);
    sig2.fill(0);
    return sdk.deriveKeys(sk, addrF);
  }

  private party(acct: AccountRef): Party {
    let p = this.parties.get(acct.address);
    if (p) return p;
    const kp = Keypair.fromSecret(acct.secret);
    p = {
      address: acct.address,
      keys: this.deriveKeys(kp),
      signer: this.m.sdk.keypairSigner(acct.secret, this.cfg.networkPassphrase),
      store: new this.m.jsonStore.JsonFileStore(join(this.cfg.dataDir, 'testnet', `${acct.address}.json`)),
      engine: null,
    };
    p.engine = this.stateEngine(p, acct.sinceLedger ?? this.startLedger);
    this.oldestLedger = Math.min(this.oldestLedger, acct.sinceLedger ?? this.startLedger);
    this.parties.set(acct.address, p);
    return p;
  }

  private stateEngine(p: Party, fromLedger: number) {
    return new this.m.sdk.StateEngine({ client: this.client, store: p.store, keys: p.keys, address: p.address, fromLedger });
  }

  /**
   * Sync an account's openings and check them against the chain. The RPC only serves
   * about 7 days of events, so an account left alone longer resumes from the current
   * ledger with its stored openings. The SDK still re-commits those against the
   * on-chain balance, so a missed event is an error, never a wrong balance.
   */
  private async sync(p: Party): Promise<Sdk> {
    try {
      return await p.engine.sync();
    } catch (e) {
      const text = e instanceof Error ? e.message : JSON.stringify(e);
      const state = await p.store.load(p.address);
      if (!state?.registered || !/ledger range|startLedger|cursor/i.test(text)) throw e instanceof Error ? e : new Error(text);
      delete state.cursor;
      await p.store.save(state);
      p.engine = this.stateEngine(p, await this.client.latestLedger());
      return p.engine.sync();
    }
  }

  private async prove(circuit: string, inputs: Record<string, string>) {
    const prover = new this.m.sdk.CircuitProver(this.m.artifacts.loadCircuit(circuit));
    try {
      const { proof } = await prover.prove(inputs);
      return proof;
    } finally {
      prover.destroy?.();
    }
  }

  private async friendbot(address: string) {
    const r = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`);
    if (!r.ok && !(await this.accountExists(address))) throw new Error(`Testnet faucet did not fund the account (${r.status}). Try again.`);
  }

  private async accountExists(address: string) {
    return (await fetch(`${this.cfg.horizonUrl}/accounts/${address}`)).ok;
  }

  async createAccount(): Promise<AccountRef> {
    const sinceLedger: number = await this.client.latestLedger();
    const kp = Keypair.random();
    await this.friendbot(kp.publicKey());
    return { address: kp.publicKey(), secret: kp.secret(), sinceLedger };
  }

  async register(acct: AccountRef): Promise<TxResult> {
    const p = this.party(acct);
    const w = this.m.sdk.buildRegisterWitness(p.keys, p.address);
    const proof = await this.prove('register', w.inputs);
    return this.tx(await this.m.sdk.submitRegister(this.client, p.signer, p.address, this.cfg.auditorId, w, proof));
  }

  async isRegistered(address: string) {
    return this.client.isRegistered(address);
  }

  async deposit(acct: AccountRef, amount: bigint) {
    const p = this.party(acct);
    return this.tx(await this.m.sdk.submitDeposit(this.client, p.signer, p.address, p.address, amount));
  }

  async merge(acct: AccountRef) {
    const p = this.party(acct);
    const r = await this.m.sdk.submitMerge(this.client, p.signer, p.address);
    await this.sync(p);
    return this.tx(r);
  }

  async transfer(from: AccountRef, to: string, amount: bigint): Promise<TransferResult> {
    const a = this.party(from);
    const dest = await this.client.confidentialBalance(to);
    if (!dest) throw new Error(`${to} is not registered for confidential balances`);
    await this.sync(a);
    const { v, r } = await a.engine.spendableForProof();
    if (BigInt(v) < amount) throw new Error('insufficient confidential spendable balance');
    const w = this.m.sdk.buildTransferWitness({ keys: a.keys, v, r, amount, pvkB: dest.viewingPublicKey, kAudR: this.kAud, kAudS: this.kAud });
    const proof = await this.prove('transfer', w.inputs);
    const res = this.tx(await this.m.sdk.submitTransfer(this.client, a.signer, a.address, to, w, proof));
    return { ...res, commitment: toHex(this.m.sdk.pointToBytes(w.payload.cTransfer)), blinding: BigInt(w.recipientView.rTransfer) };
  }

  async findPayment(from: string, to: AccountRef) {
    const p = this.party(to);
    const s = await this.sync(p);
    const amount = BigInt(s.receiving.v);
    if (amount === 0n) return null;
    const blinding = BigInt(s.receiving.r);
    const chain = await this.client.confidentialBalance(to.address);
    const commitment = toHex(this.m.sdk.pointToBytes(chain.receivingBalance));
    if (!verifyOpening(commitment, amount, blinding)) throw new Error('claim account opening does not match the chain');
    const ev = (await this.rawEvents(to.sinceLedger)).find((e) => e.type === 'transfer' && e.from === from && e.to === to.address);
    if (!ev) throw new Error('the payment arrived, but its transaction is outside the RPC window');
    return { ...this.tx(ev), commitment, amount, blinding };
  }

  async withdraw(acct: AccountRef, to: string, amount: bigint) {
    const p = this.party(acct);
    // A brand-new wallet has to exist on-chain before it can hold XLM.
    if (!(await this.accountExists(to))) await this.friendbot(to);
    await this.sync(p);
    const { v, r } = await p.engine.spendableForProof();
    if (BigInt(v) < amount) throw new Error('insufficient confidential spendable balance');
    const w = this.m.sdk.buildWithdrawWitness({ keys: p.keys, v, r, amount, kAudS: this.kAud });
    const proof = await this.prove('withdraw', w.inputs);
    const res = await this.m.sdk.submitWithdraw(this.client, p.signer, p.address, to, amount, w, proof);
    return this.tx(res);
  }

  async balance(acct: AccountRef): Promise<ConfidentialBalance> {
    const s = await this.sync(this.party(acct));
    return { spendable: BigInt(s.spendable.v), receiving: BigInt(s.receiving.v) };
  }

  async publicBalance(address: string) {
    const r = await fetch(`${this.cfg.horizonUrl}/accounts/${address}`);
    if (!r.ok) return 0n;
    const j = (await r.json()) as { balances: { asset_type: string; balance: string }[] };
    const native = j.balances.find((b) => b.asset_type === 'native');
    return native ? BigInt(native.balance.replace('.', '')) : 0n;
  }

  /** Token events from `from`, or as far back as the RPC serves (about 7 days). */
  private async rawEvents(from?: number): Promise<Sdk[]> {
    const latest: number = await this.client.latestLedger();
    // Our accounts have no events before the oldest one was created.
    const oldest = Math.max(from ?? this.oldestLedger, latest - 100_000, 1);
    const page = await this.m.sdk.fetchEvents(this.client, { startLedger: oldest, contractId: this.token, pageLimit: 200 });
    return page.events;
  }

  async events(address?: string): Promise<LedgerEvent[]> {
    return (await this.rawEvents())
      .map((e: Sdk): LedgerEvent & { ledger: number } => ({
        kind: e.type,
        txHash: e.txHash,
        at: '',
        ledger: e.ledger,
        explorerUrl: this.explorer(e.txHash),
        from: e.from ?? e.account,
        to: e.to,
        publicAmount: e.amount?.toString(),
      }))
      .filter((e) => !address || e.from === address || e.to === address)
      .reverse();
  }

  async exportState() {
    const dir = join(this.cfg.dataDir, 'testnet');
    const files: Record<string, unknown> = {};
    for (const f of readdirSync(dir)) if (f.endsWith('.json')) files[f] = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const dep = deploymentFile(this.cfg.dataDir);
    return { openingStores: files, deployment: existsSync(dep) ? JSON.parse(readFileSync(dep, 'utf8')) : undefined };
  }

  async importState(state: unknown) {
    const dir = join(this.cfg.dataDir, 'testnet');
    const { openingStores: files = {}, deployment } = state as { openingStores?: Record<string, unknown>; deployment?: Deployment };
    if (deployment && deployment.token !== this.token) {
      writeFileSync(deploymentFile(this.cfg.dataDir), JSON.stringify(deployment, null, 2), { mode: 0o600 });
      throw new Error('This backup uses another token contract. Its deployment is now saved: restart the server and restore again.');
    }
    for (const [f, v] of Object.entries(files)) {
      if (!/^G[A-Z0-9]{55}\.json$/.test(f)) continue;
      writeFileSync(join(dir, f), JSON.stringify(v, null, 2));
    }
    this.parties.clear();
  }
}
