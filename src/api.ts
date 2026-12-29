import { demoApi } from './demo.ts';
import type { Sealed } from '../shared/aead.ts';
import type { PasskeyAssertion, PasskeyKey } from '../shared/claim.ts';
import type { Manifest } from '../shared/manifest.ts';

async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j as T;
}

export interface TreasuryView {
  foundationName: string;
  address: string;
  registeredTx?: string;
  spendable: string;
  receiving: string;
  publicBalance: string;
}
export interface Status {
  engine: 'sim' | 'testnet';
  network: string;
  treasury: TreasuryView | null;
}
export interface Batch {
  batchId: string;
  title: string;
  createdAt: string;
  status: 'executing' | 'complete' | 'failed';
  error?: string;
  steps: { at: string; msg: string; txHash?: string }[];
  granteeCount: number;
  total: string;
  amounts?: string[];
  names?: string[];
  manifest?: Manifest;
  viewKey?: string;
  claimLinks?: { name: string; path: string }[];
  claimed: number;
  claimStatus?: ('unclaimed' | 'partial' | 'claimed')[];
}
export interface LedgerEvent {
  kind: string;
  txHash: string;
  at: string;
  ledger?: number;
  explorerUrl?: string;
  from?: string;
  to?: string;
  publicAmount?: string;
  commitment?: string;
}
export interface ClaimView {
  claimId: string;
  name: string;
  foundation: string;
  batchTitle: string;
  address: string;
  network: 'sim' | 'testnet';
  commitment: string;
  txHash: string;
  sealed: Sealed;
  withdrawals: { at: string; amount: string; destination: string; txHash: string }[];
  done: boolean;
  passkeyId?: string;
}

const httpApi = {
  status: () => call<Status>('/api/status'),
  setup: (foundationName: string) => call('/api/treasury/setup', { foundationName }),
  fund: (amount: bigint) => call('/api/treasury/fund', { amount }),
  batches: () => call<Batch[]>('/api/batches'),
  batch: (id: string) => call<Batch>(`/api/batches/${id}`),
  createBatch: (title: string, grantees: { name: string; amount: string }[]) => call<Batch>('/api/batches', { title, grantees }),
  manifest: (id: string) => call<Manifest>(`/api/public/manifest/${id}`),
  ledger: () => call<LedgerEvent[]>('/api/public/ledger'),
  retryBatch: (id: string) => call<Batch>(`/api/batches/${id}/retry`, {}),
  claimView: (id: string) => call<ClaimView>(`/api/claim/${id}`),
  challenge: (id: string) => call<{ nonce: string }>(`/api/claim/${id}/challenge`, {}),
  redeem: (id: string, body: { key: string; destination: string; amount: string; newPasskey?: PasskeyKey; assertion?: PasskeyAssertion }) =>
    call<{ txHash: string; explorerUrl?: string }>(`/api/claim/${id}/redeem`, body),
  backupState: () => call<unknown>('/api/backup/state'),
  restore: (state: unknown) => call('/api/backup/restore', state),
};

/** True in the public build, which runs the simulation in the browser instead of a server. */
export const IS_DEMO = import.meta.env.VITE_DEMO === '1';
export const api: typeof httpApi = IS_DEMO ? demoApi : httpApi;
