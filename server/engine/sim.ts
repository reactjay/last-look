// A local ledger that follows the confidential-token rules closely enough to demo
// and test the console end to end without network or proving time:
//   - accounts must register before holding a confidential balance
//   - deposits and withdrawals have public amounts
//   - transfers publish from/to and a commitment, never the amount
//   - incoming funds land in `receiving` and must be merged before spending
//   - spending more than the spendable balance fails (the real circuit's range check)

import { randomBytes, toHex } from '../../shared/encoding.ts';
import { commitHex, randomScalar } from '../../shared/pedersen.ts';
import { randomStellarKeypair } from '../../shared/strkey.ts';
import type { AccountRef, ConfidentialBalance, LedgerEvent, SettlementEngine, TransferResult, TxResult } from './types.ts';

interface SimAccount {
  registered: boolean;
  publicBalance: string;
  spendable: string;
  receiving: string;
}

interface SimState {
  accounts: Record<string, SimAccount>;
  events: LedgerEvent[];
  /** Openings by tx hash. On testnet the recipient decrypts these from the event. */
  openings: Record<string, { amount: string; blinding: string }>;
  ledger: number;
}

const STARTING_XLM = 10_000n * 10_000_000n; // like friendbot

export class SimEngine implements SettlementEngine {
  readonly name = 'sim' as const;
  readonly networkLabel = 'Simulated ledger (local)';
  readonly token = '';
  private s: SimState = { accounts: {}, events: [], openings: {}, ledger: 1000 };

  constructor(private persist: () => void = () => {}) {}

  private acct(address: string): SimAccount {
    const a = this.s.accounts[address];
    if (!a) throw new Error(`unknown account ${address}`);
    return a;
  }

  private emit(e: Omit<LedgerEvent, 'txHash' | 'at'>): TxResult {
    const txHash = toHex(randomBytes(32));
    this.s.ledger += 1;
    this.s.events.push({ ...e, txHash, at: new Date().toISOString() });
    this.persist();
    return { txHash, ledger: this.s.ledger };
  }

  async createAccount(): Promise<AccountRef> {
    const { publicKey, secret } = randomStellarKeypair();
    this.s.accounts[publicKey] = { registered: false, publicBalance: STARTING_XLM.toString(), spendable: '0', receiving: '0' };
    this.persist();
    return { address: publicKey, secret };
  }

  async register(acct: AccountRef): Promise<TxResult> {
    const a = this.acct(acct.address);
    if (a.registered) throw new Error('already registered');
    a.registered = true;
    return this.emit({ kind: 'register', from: acct.address });
  }

  async isRegistered(address: string) {
    return !!this.s.accounts[address]?.registered;
  }

  async deposit(acct: AccountRef, amount: bigint): Promise<TxResult> {
    const a = this.acct(acct.address);
    if (!a.registered) throw new Error('register first');
    if (BigInt(a.publicBalance) < amount) throw new Error('insufficient public balance');
    a.publicBalance = (BigInt(a.publicBalance) - amount).toString();
    a.receiving = (BigInt(a.receiving) + amount).toString();
    return this.emit({ kind: 'deposit', from: acct.address, to: acct.address, publicAmount: amount.toString() });
  }

  async merge(acct: AccountRef): Promise<TxResult> {
    const a = this.acct(acct.address);
    a.spendable = (BigInt(a.spendable) + BigInt(a.receiving)).toString();
    a.receiving = '0';
    return this.emit({ kind: 'merge', from: acct.address });
  }

  async transfer(from: AccountRef, to: string, amount: bigint): Promise<TransferResult> {
    const a = this.acct(from.address);
    const b = this.acct(to);
    if (!a.registered || !b.registered) throw new Error('both parties must be registered');
    if (BigInt(a.spendable) < amount) throw new Error('insufficient confidential spendable balance');
    const blinding = randomScalar();
    const commitment = commitHex(amount, blinding);
    a.spendable = (BigInt(a.spendable) - amount).toString();
    b.receiving = (BigInt(b.receiving) + amount).toString();
    const tx = this.emit({ kind: 'transfer', from: from.address, to, commitment });
    this.s.openings[tx.txHash] = { amount: amount.toString(), blinding: blinding.toString() };
    this.persist();
    return { ...tx, commitment, blinding };
  }

  async findPayment(from: string, to: AccountRef) {
    const e = this.s.events.find((x) => x.kind === 'transfer' && x.from === from && x.to === to.address);
    if (!e) return null;
    const o = this.s.openings[e.txHash];
    return { txHash: e.txHash, commitment: e.commitment!, amount: BigInt(o.amount), blinding: BigInt(o.blinding) };
  }

  async withdraw(acct: AccountRef, to: string, amount: bigint): Promise<TxResult> {
    const a = this.acct(acct.address);
    if (BigInt(a.spendable) < amount) throw new Error('insufficient confidential spendable balance');
    a.spendable = (BigInt(a.spendable) - amount).toString();
    const dest = (this.s.accounts[to] ??= { registered: false, publicBalance: '0', spendable: '0', receiving: '0' });
    dest.publicBalance = (BigInt(dest.publicBalance) + amount).toString();
    return this.emit({ kind: 'withdraw', from: acct.address, to, publicAmount: amount.toString() });
  }

  async balance(acct: AccountRef): Promise<ConfidentialBalance> {
    const a = this.acct(acct.address);
    return { spendable: BigInt(a.spendable), receiving: BigInt(a.receiving) };
  }

  async publicBalance(address: string) {
    return BigInt(this.s.accounts[address]?.publicBalance ?? '0');
  }

  async events(address?: string) {
    const all = address ? this.s.events.filter((e) => e.from === address || e.to === address) : this.s.events;
    return [...all].reverse();
  }

  snapshot(): unknown {
    return structuredClone(this.s);
  }

  restore(state: unknown) {
    this.s = structuredClone(state as SimState);
  }

  async exportState() {
    return this.snapshot();
  }

  async importState(state: unknown) {
    this.restore(state);
    this.persist();
  }
}
