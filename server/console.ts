// The grant-disbursement workflow on top of a SettlementEngine:
//   treasury setup → funding → batch (claim accounts, confidential transfers,
//   signed manifest, view key, claim links) → grantee withdrawals → backup/restore.
//
// Claim accounts are saved before they are paid, and a retry asks the ledger what each
// one received, so a batch that stops halfway never pays anyone twice.

import { seal, type Sealed } from '../shared/aead.ts';
import { claimAad, openClaim, withdrawChallenge, type PasskeyAssertion, type PasskeyKey } from '../shared/claim.ts';
import { randomBytes, toB64u, toHex } from '../shared/encoding.ts';
import { buildManifest, type Manifest } from '../shared/manifest.ts';
import { isAddress, signText } from '../shared/strkey.ts';
import type { AccountRef, SettlementEngine } from './engine/types.ts';
import { verifyAssertion } from './webauthn.ts';

export interface GranteeInput {
  name: string;
  amount: string; // stroops
}

/** One grantee's progress through a batch. Foundation-private. */
interface PaymentRecord {
  name: string;
  amount: string;
  account?: AccountRef; // custody key; removed once it is sealed into the claim
  registered?: boolean;
  txHash?: string;
  commitment?: string;
  blinding?: string;
}

export interface ClaimRecord {
  claimId: string;
  batchId: string;
  index: number;
  name: string;
  address: string;
  sinceLedger?: number;
  sealed: Sealed; // ClaimSecret under the link key
  withdrawals: { at: string; amount: string; destination: string; txHash: string }[];
  done: boolean;
  /** Bound on the first withdrawal. After that, the link alone can't move funds. */
  passkey?: PasskeyKey;
}

export interface BatchStep {
  at: string;
  msg: string;
  txHash?: string;
}

export interface BatchRecord {
  batchId: string;
  title: string;
  createdAt: string;
  status: 'executing' | 'complete' | 'failed';
  error?: string;
  steps: BatchStep[];
  granteeCount: number;
  total: string; // foundation-private
  payments: PaymentRecord[]; // foundation-private
  origin: string;
  manifest?: Manifest;
  viewKey?: string; // foundation-private; hand to the auditor
  claimLinks?: { name: string; path: string }[]; // foundation-private
}

const STATE_VERSION = 2;

export interface ConsoleState {
  version: number;
  foundationName?: string;
  treasury?: AccountRef & { registeredTx?: string };
  batches: BatchRecord[];
  claims: ClaimRecord[];
}

export interface StateStore {
  load(): string | null;
  save(json: string): void;
}

export class GrantConsole {
  state: ConsoleState = { version: STATE_VERSION, batches: [], claims: [] };
  private locks = new Map<string, Promise<unknown>>();
  private nonces = new Map<string, { nonce: string; expires: number }>();

  constructor(public engine: SettlementEngine, private store: StateStore) {
    const saved = store.load();
    if (saved) this.state = JSON.parse(saved);
    for (const b of this.state.batches) {
      if (b.status !== 'executing') continue;
      b.status = 'failed';
      b.error = 'The console stopped while this batch was running. Retry to finish it.';
    }
  }

  save() {
    this.store.save(JSON.stringify(this.state, null, 2));
  }

  /** Run one job at a time per key: two jobs must never spend the same balance at once. */
  private exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.locks.get(key) ?? Promise.resolve()).then(fn);
    this.locks.set(key, run.catch(() => {}));
    return run;
  }

  private requireTreasury(): AccountRef {
    if (!this.state.treasury?.registeredTx) throw new Error('set up the foundation treasury first');
    return this.state.treasury;
  }

  // ── Treasury ────────────────────────────────────────────────────────────────

  setupTreasury(foundationName: string) {
    return this.exclusive('treasury', async () => {
      if (this.state.treasury?.registeredTx) throw new Error('treasury already set up');
      this.state.foundationName = foundationName.trim() || 'Unnamed Foundation';
      this.state.treasury ??= await this.engine.createAccount();
      const acct = this.state.treasury;
      this.save(); // keep the key even if registering fails
      const tx = await this.engine.register(acct);
      acct.registeredTx = tx.txHash;
      this.save();
      return tx;
    });
  }

  fundTreasury(amount: bigint) {
    if (amount <= 0n) throw new Error('amount must be positive');
    const t = this.requireTreasury();
    return this.exclusive('treasury', async () => {
      const deposit = await this.engine.deposit(t, amount);
      const merge = await this.engine.merge(t);
      return { deposit, merge };
    });
  }

  async treasuryView() {
    const t = this.state.treasury;
    if (!t?.registeredTx) return null;
    // Share the lock: on testnet a balance read syncs the same state a payment uses.
    const bal = this.balanceNow(t);
    return {
      foundationName: this.state.foundationName,
      address: t.address,
      registeredTx: t.registeredTx,
      ...(await bal),
      publicBalance: (await this.engine.publicBalance(t.address)).toString(),
    };
  }

  private lastBalance = { spendable: '0', receiving: '0' };
  private async balanceNow(t: AccountRef) {
    // Don't make the UI wait for a running batch; show the last known balance.
    if (this.state.batches.some((b) => b.status === 'executing')) return this.lastBalance;
    return this.exclusive('treasury', async () => {
      const b = await this.engine.balance(t);
      return (this.lastBalance = { spendable: b.spendable.toString(), receiving: b.receiving.toString() });
    });
  }

  // ── Batches ─────────────────────────────────────────────────────────────────

  /** Kicks off a batch and returns at once; progress shows up in `steps`. */
  startBatch(title: string, grantees: GranteeInput[], origin: string): BatchRecord {
    this.requireTreasury();
    if (grantees.length === 0) throw new Error('add at least one grantee');
    if (grantees.length > 50) throw new Error('max 50 grantees per batch');
    const payments: PaymentRecord[] = grantees.map((g) => {
      const name = g.name.trim();
      if (!name) throw new Error('every grantee needs a name');
      if (BigInt(g.amount) <= 0n) throw new Error(`amount for ${name} must be positive`);
      return { name, amount: BigInt(g.amount).toString() };
    });
    const batch: BatchRecord = {
      batchId: `b-${toHex(randomBytes(5))}`,
      title: title.trim() || 'Untitled batch',
      createdAt: new Date().toISOString(),
      status: 'executing',
      steps: [],
      granteeCount: payments.length,
      total: payments.reduce((a, p) => a + BigInt(p.amount), 0n).toString(),
      payments,
      origin,
    };
    this.state.batches.unshift(batch);
    this.launch(batch);
    return batch;
  }

  /** Continue a failed batch. Finished payments are skipped, unknown ones are looked up. */
  retryBatch(id: string): BatchRecord {
    const b = this.batch(id);
    if (b.status !== 'failed') throw new Error('only a failed batch can be retried');
    b.status = 'executing';
    b.error = undefined;
    this.launch(b);
    return b;
  }

  private launch(b: BatchRecord) {
    this.save();
    void this.exclusive('treasury', () => this.runBatch(b)).catch((e: Error) => {
      b.status = 'failed';
      b.error = e.message;
      this.log(b, `Stopped: ${e.message}`);
    });
  }

  private log(b: BatchRecord, msg: string, txHash?: string) {
    b.steps.push({ at: new Date().toISOString(), msg, txHash });
    this.save();
  }

  private async runBatch(b: BatchRecord) {
    const e = this.engine;
    const treasury = this.requireTreasury();

    // 0. On a retry, ask the ledger first: did an earlier payment already go through?
    for (const p of b.payments) {
      if (!p.registered || p.txHash) continue;
      const found = await e.findPayment(treasury.address, p.account!);
      if (found) {
        if (found.amount !== BigInt(p.amount)) throw new Error(`${p.name} received an unexpected amount; check the ledger before retrying`);
        Object.assign(p, { txHash: found.txHash, commitment: found.commitment, blinding: found.blinding.toString() });
        this.log(b, `The earlier payment to ${p.name} had gone through`, found.txHash);
      }
    }

    const due = b.payments.filter((p) => !p.txHash).reduce((a, p) => a + BigInt(p.amount), 0n);
    let bal = await e.balance(treasury);
    if (bal.receiving > 0n && bal.spendable < due) {
      const m = await e.merge(treasury);
      this.log(b, 'Merged incoming funds into spendable balance', m.txHash);
      bal = await e.balance(treasury);
    }
    if (bal.spendable < due) throw new Error('treasury confidential balance is below the batch total; fund it first');

    // 1. A claim account per grantee, registered for confidential balances.
    for (const p of b.payments) {
      if (p.registered) continue;
      p.account ??= await e.createAccount();
      this.save();
      const known = await e.isRegistered(p.account.address);
      const r = known ? undefined : await e.register(p.account);
      p.registered = true;
      this.log(b, `Claim account ready for ${p.name}`, r?.txHash);
    }

    // 2. Confidential transfers. Counterparties are public; amounts aren't.
    for (const p of b.payments) {
      if (p.txHash) continue;
      const r = await e.transfer(treasury, p.account!.address, BigInt(p.amount));
      Object.assign(p, { txHash: r.txHash, commitment: r.commitment, blinding: r.blinding.toString() });
      this.log(b, `Confidential payment to ${p.name}`, r.txHash);
    }

    // 3. Record each claim account's opening now, while its events are still served.
    for (const p of b.payments) await e.balance(p.account!);

    // 4. Signed public manifest plus the auditor view key.
    const { manifest, viewKey } = await buildManifest({
      batchId: b.batchId,
      title: b.title,
      foundation: { name: this.state.foundationName ?? '', address: treasury.address },
      network: e.name,
      token: e.token,
      payments: b.payments.map((p) => ({
        name: p.name,
        address: p.account!.address,
        txHash: p.txHash!,
        commitment: p.commitment!,
        amount: BigInt(p.amount),
        blinding: BigInt(p.blinding!),
      })),
      sign: (text) => toHex(signText(treasury.secret, text)),
    });

    // 5. Claim links. The key rides in the URL fragment and stays in the foundation-private
    //    batch record (and its backup) so the foundation can resend a lost link.
    const claims: ClaimRecord[] = [];
    const links: { name: string; path: string }[] = [];
    for (const [index, p] of b.payments.entries()) {
      const claimId = toHex(randomBytes(8));
      const key = randomBytes(32);
      const secret = JSON.stringify({ secret: p.account!.secret, amount: p.amount, blinding: p.blinding });
      claims.push({
        claimId,
        batchId: b.batchId,
        index,
        name: p.name,
        address: p.account!.address,
        sinceLedger: p.account!.sinceLedger,
        sealed: await seal(key, secret, claimAad(claimId)),
        withdrawals: [],
        done: false,
      });
      links.push({ name: p.name, path: `${b.origin}/#/claim/${claimId}/${toB64u(key)}` });
    }
    this.state.claims.push(...claims);
    for (const p of b.payments) delete p.account;
    b.manifest = manifest;
    b.viewKey = viewKey;
    b.claimLinks = links;
    b.status = 'complete';
    this.log(b, `Public record signed · ${manifest.digest.slice(0, 16)}`);
  }

  batch(id: string) {
    const b = this.state.batches.find((x) => x.batchId === id);
    if (!b) throw new Error('batch not found');
    return b;
  }

  /** What the foundation's own screens get. No custody keys. */
  batchSummary(b: BatchRecord) {
    const { payments, origin: _o, ...rest } = b;
    const claims = this.state.claims.filter((c) => c.batchId === b.batchId);
    return {
      ...rest,
      names: payments.map((p) => p.name),
      amounts: payments.map((p) => p.amount),
      claimed: claims.filter((c) => c.withdrawals.length > 0).length,
      claimStatus: payments.map((_, i) => {
        const c = claims.find((x) => x.index === i);
        return c?.done ? 'claimed' : c?.withdrawals.length ? 'partial' : 'unclaimed';
      }),
    };
  }

  // ── Claims ──────────────────────────────────────────────────────────────────

  private claim(id: string) {
    const c = this.state.claims.find((x) => x.claimId === id);
    if (!c) throw new Error('claim link not found');
    return c;
  }

  /** Everything the claim page needs. The amount stays sealed; the browser opens it. */
  claimView(id: string) {
    const c = this.claim(id);
    const b = this.batch(c.batchId);
    const g = b.manifest!.grantees[c.index];
    return {
      claimId: c.claimId,
      name: c.name,
      foundation: this.state.foundationName,
      batchTitle: b.title,
      address: c.address,
      network: this.engine.name,
      commitment: g.commitment,
      txHash: g.txHash,
      sealed: c.sealed,
      withdrawals: c.withdrawals,
      done: c.done,
      passkeyId: c.passkey?.credentialId,
    };
  }

  /** Single-use nonce for a passkey-approved withdrawal. */
  challenge(id: string) {
    this.claim(id);
    const nonce = toHex(randomBytes(16));
    this.nonces.set(id, { nonce, expires: Date.now() + 5 * 60_000 });
    return { nonce };
  }

  /**
   * Withdraw some or all of a grant to a regular wallet. The link key is needed here
   * because the console builds the proof with the claim account's key.
   */
  redeem(
    id: string,
    input: { key: string; destination: string; amount: string; origin: string; newPasskey?: PasskeyKey; assertion?: PasskeyAssertion },
  ) {
    const c = this.claim(id);
    return this.exclusive(id, async () => {
      const { destination } = input;
      const amount = BigInt(input.amount);
      if (c.done) throw new Error('This grant has already been withdrawn in full.');
      if (!isAddress(destination)) throw new Error('That is not a valid Stellar address.');
      if (amount <= 0n) throw new Error('Enter an amount above zero.');
      const s = await openClaim(id, c.sealed, input.key);

      if (c.passkey) {
        const n = this.nonces.get(id);
        this.nonces.delete(id);
        if (!input.assertion || !n || n.expires < Date.now()) throw new Error('Approve this withdrawal with the passkey you used before.');
        const challenge = await withdrawChallenge({ claimId: id, destination, amount: amount.toString(), nonce: n.nonce });
        await verifyAssertion(input.assertion, c.passkey, challenge, input.origin);
      }

      const acct: AccountRef = { address: c.address, secret: s.secret, sinceLedger: c.sinceLedger };
      const bal = await this.engine.balance(acct);
      const left = bal.spendable + bal.receiving;
      if (amount > left) throw new Error('That is more than what is left of this grant.');
      if (input.newPasskey && !c.passkey) {
        c.passkey = { credentialId: String(input.newPasskey.credentialId), publicKey: String(input.newPasskey.publicKey) };
        this.save();
      }
      if (bal.receiving > 0n) await this.engine.merge(acct);
      const w = await this.engine.withdraw(acct, destination, amount);
      c.withdrawals.push({ at: new Date().toISOString(), amount: amount.toString(), destination, txHash: w.txHash });
      c.done = amount === left;
      this.save();
      return w;
    });
  }

  // ── Opening backup ─────────────────────────────────────────────────────────

  async exportState() {
    return { console: this.state, engine: await this.engine.exportState(), engineName: this.engine.name };
  }

  importState(s: { console: ConsoleState; engine: unknown; engineName: string }) {
    if (s?.console?.version !== STATE_VERSION) throw new Error('This backup is from an older version of Last Look.');
    if (s.engineName !== this.engine.name) throw new Error(`This backup is for ${s.engineName}, but the console is running ${this.engine.name}.`);
    if (this.state.batches.some((b) => b.status === 'executing')) throw new Error('Wait for the running batch to finish first.');
    return this.exclusive('treasury', async () => {
      await this.engine.importState(s.engine);
      this.state = structuredClone(s.console);
      for (const b of this.state.batches) if (b.status === 'executing') Object.assign(b, { status: 'failed', error: 'This batch was running when the backup was made. Retry to finish it.' });
      this.save();
    });
  }
}
