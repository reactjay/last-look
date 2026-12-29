// The settlement engine is the only thing that touches a ledger. The console,
// manifest and auditor logic are identical across engines.
//
//   sim      – an in-process ledger that models the confidential-token rules
//              (public counterparties, committed amounts, public deposit/withdraw).
//              Instant, so a demo always runs.
//   testnet  – Stellar testnet through OpenZeppelin's stellar-confidential v0.8.0
//              contracts, via stellar-confidential-token-sdk (UltraHonk proofs).

export interface AccountRef {
  address: string; // Stellar G… address
  secret: string; // Stellar S… seed (held by the console's custody layer)
  sinceLedger?: number; // ledger at creation: where event sync starts (testnet)
}

export interface TxResult {
  txHash: string;
  ledger?: number;
  explorerUrl?: string;
}

/** A confidential transfer plus the opening of its on-chain commitment. */
export interface TransferResult extends TxResult {
  commitment: string; // on-chain c_transfer, hex be(x)||be(y)
  blinding: bigint;
}

export interface LedgerEvent {
  kind: 'register' | 'deposit' | 'merge' | 'transfer' | 'withdraw';
  txHash: string;
  at: string; // ISO time, or '' where only the ledger number is known
  ledger?: number;
  explorerUrl?: string;
  from?: string;
  to?: string;
  /** Present only where the protocol makes it public (deposit, withdraw). */
  publicAmount?: string;
  /** Hex commitment, where the engine exposes one (sim). */
  commitment?: string;
}

export interface ConfidentialBalance {
  spendable: bigint;
  receiving: bigint;
}

export interface SettlementEngine {
  readonly name: 'sim' | 'testnet';
  readonly networkLabel: string;
  /** Confidential token contract ('' on the simulated ledger). */
  readonly token: string;

  createAccount(): Promise<AccountRef>;
  register(acct: AccountRef): Promise<TxResult>;
  isRegistered(address: string): Promise<boolean>;
  /** Public → confidential. Amount is visible on-chain (like a funding wire). */
  deposit(acct: AccountRef, amount: bigint): Promise<TxResult>;
  /** Fold the receiving accumulator into the spendable one. */
  merge(acct: AccountRef): Promise<TxResult>;
  /** Confidential transfer. Counterparties are public, the amount is hidden. */
  transfer(from: AccountRef, to: string, amount: bigint): Promise<TransferResult>;
  /**
   * The transfer that landed in a fresh, never-merged claim account, or null. Lets an
   * interrupted batch find out whether a payment went through instead of paying twice.
   */
  findPayment(from: string, to: AccountRef): Promise<(TransferResult & { amount: bigint }) | null>;
  /** Confidential → public. Amount becomes visible at this point. */
  withdraw(acct: AccountRef, to: string, amount: bigint): Promise<TxResult>;
  balance(acct: AccountRef): Promise<ConfidentialBalance>;
  publicBalance(address: string): Promise<bigint>;
  events(address?: string): Promise<LedgerEvent[]>;
  /** Engine-private state that must survive (openings, sync cursors). Included in backups. */
  exportState(): Promise<unknown>;
  importState(state: unknown): Promise<void>;
}
