// The disbursement manifest and the auditor view key.
//
//  * The MANIFEST is public and signed with the treasury key. It lists every grantee
//    (name, address, transaction) and the commitment to each amount, but no amounts.
//    Each commitment is the transfer's own on-chain `c_transfer`.
//
//  * The AUDIT PACKET sits inside the manifest, encrypted under a random per-batch
//    key. It holds the opening (amount, blinding) of every one of those commitments.
//
//  * The VIEW KEY is that per-batch key, as an `llvk1_…` string. It opens amounts for
//    this batch only. It can't move funds.

import { open, seal, sha256Hex, type Sealed } from './aead.ts';
import { canonicalJson, fromB64u, randomBytes, toB64u } from './encoding.ts';
import type { ChainTransfer } from './chain.ts';
import { mod, pointHex, sumPoints, verifyOpening } from './pedersen.ts';
import { verifyText } from './strkey.ts';

export const MANIFEST_VERSION = 'last-look/manifest/v2';

export interface ManifestGrantee {
  index: number;
  name: string;
  address: string; // on-chain recipient (claim account)
  txHash: string; // confidential transfer tx
  commitment: string; // the transfer's on-chain c_transfer, hex be(x)||be(y)
}

export interface Manifest {
  version: typeof MANIFEST_VERSION;
  batchId: string;
  title: string;
  foundation: { name: string; address: string };
  network: 'sim' | 'testnet';
  token: string; // confidential token contract ('' on the simulated ledger)
  createdAt: string;
  grantees: ManifestGrantee[];
  totalCommitment: string; // Σ C_i
  auditPacket: Sealed;
  digest: string; // sha256 of the canonical manifest without `digest` and `signature`
  signature: string; // ed25519 by the treasury key over signedText(digest)
}

export interface Opening {
  index: number;
  amount: string; // stroops, decimal string
  blinding: string; // scalar, decimal string
}

export interface AuditPacket {
  batchId: string;
  openings: Opening[];
  total: string;
  totalBlinding: string;
}

export interface Payment {
  name: string;
  address: string;
  txHash: string;
  commitment: string;
  amount: bigint;
  blinding: bigint;
}

export function encodeViewKey(key: Uint8Array, batchId: string): string {
  return `llvk1_${batchId}_${toB64u(key)}`;
}

export function decodeViewKey(vk: string): { batchId: string; key: Uint8Array } {
  const m = /^llvk1_([A-Za-z0-9-]+)_([A-Za-z0-9_-]{43})$/.exec(vk.trim());
  if (!m) throw new Error('not a Last Look view key (expected llvk1_<batch>_<key>)');
  return { batchId: m[1], key: fromB64u(m[2]) };
}

const aadFor = (batchId: string) => `${MANIFEST_VERSION}|${batchId}`;

export async function manifestDigest(m: object): Promise<string> {
  const { digest: _d, signature: _s, ...rest } = m as Partial<Manifest>;
  return sha256Hex(canonicalJson(rest));
}

export const signedText = (digest: string) => `${MANIFEST_VERSION}|${digest}`;

export async function buildManifest(input: {
  batchId: string;
  title: string;
  foundation: { name: string; address: string };
  network: Manifest['network'];
  token: string;
  payments: Payment[];
  sign: (text: string) => string;
}): Promise<{ manifest: Manifest; viewKey: string }> {
  const { batchId, payments } = input;
  const packet: AuditPacket = {
    batchId,
    openings: payments.map((p, index) => ({ index, amount: p.amount.toString(), blinding: p.blinding.toString() })),
    total: payments.reduce((a, p) => a + p.amount, 0n).toString(),
    totalBlinding: mod(payments.reduce((a, p) => a + p.blinding, 0n)).toString(),
  };
  const key = randomBytes(32);
  const body = {
    version: MANIFEST_VERSION as typeof MANIFEST_VERSION,
    batchId,
    title: input.title,
    foundation: input.foundation,
    network: input.network,
    token: input.token,
    createdAt: new Date().toISOString(),
    grantees: payments.map(({ name, address, txHash, commitment }, index) => ({ index, name, address, txHash, commitment })),
    totalCommitment: pointHex(sumPoints(payments.map((p) => p.commitment))),
    auditPacket: await seal(key, canonicalJson(packet), aadFor(batchId)),
  };
  const digest = await manifestDigest(body);
  return { manifest: { ...body, digest, signature: input.sign(signedText(digest)) }, viewKey: encodeViewKey(key, batchId) };
}

export interface AuditCheck {
  label: string;
  ok: boolean;
  detail?: string;
}

export interface AuditRow {
  index: number;
  name: string;
  address: string;
  txHash: string;
  amount: bigint;
  amountOk: boolean;
  /** What the ledger says about this payment. */
  ledger: 'match' | 'mismatch' | 'missing';
}

export interface AuditReport {
  ok: boolean;
  batchId: string;
  title: string;
  foundation: string;
  network: Manifest['network'];
  token: string;
  total: bigint;
  rows: AuditRow[];
  checks: AuditCheck[];
}

/**
 * Verify a batch from the public manifest, the view key and the ledger itself.
 * `lookup` returns the transfer recorded under a transaction hash. A batch only
 * passes if every payment is found on the ledger and matches.
 */
export async function auditManifest(
  m: Manifest,
  viewKey: string,
  lookup: (txHash: string) => Promise<ChainTransfer | null>,
): Promise<AuditReport> {
  if (m.version !== MANIFEST_VERSION) throw new Error('This public record is from an older version of Last Look and can no longer be audited.');
  const { batchId, key } = decodeViewKey(viewKey);
  if (batchId !== m.batchId) throw new Error(`This auditor key is for batch ${batchId}, not ${m.batchId}.`);
  const packet = JSON.parse(await open(key, m.auditPacket, aadFor(m.batchId))) as AuditPacket;

  const transfers = await Promise.all(m.grantees.map((g) => lookup(g.txHash)));
  const rows: AuditRow[] = [];
  for (const [i, g] of m.grantees.entries()) {
    const o = packet.openings.find((x) => x.index === g.index);
    const amount = o ? BigInt(o.amount) : 0n;
    const t = transfers[i];
    const same = !!t && t.successful && t.contract === m.token && t.from === m.foundation.address && t.to === g.address && t.commitment === g.commitment;
    rows.push({
      index: g.index,
      name: g.name,
      address: g.address,
      txHash: g.txHash,
      amount,
      amountOk: !!o && verifyOpening(g.commitment, amount, BigInt(o.blinding)),
      ledger: !t ? 'missing' : same ? 'match' : 'mismatch',
    });
  }

  const n = rows.length;
  const digest = await manifestDigest(m);
  const total = BigInt(packet.total);
  const count = (f: (r: AuditRow) => boolean) => rows.filter(f).length;
  const checks: AuditCheck[] = [
    { label: 'Public record is unaltered and signed by the treasury', ok: digest === m.digest && verifyText(m.foundation.address, signedText(digest), m.signature) },
    {
      label: `Each payment matches its ledger transaction (${count((r) => r.ledger === 'match')}/${n})`,
      ok: n > 0 && rows.every((r) => r.ledger === 'match'),
      detail: rows.some((r) => r.ledger === 'missing') ? 'some transactions were not found' : undefined,
    },
    { label: 'No transaction is counted twice', ok: new Set(m.grantees.map((g) => g.txHash)).size === n },
    { label: `Each amount opens its payment's commitment (${count((r) => r.amountOk)}/${n})`, ok: n > 0 && rows.every((r) => r.amountOk) },
    {
      label: 'Individual amounts add up to the declared total',
      ok:
        rows.reduce((a, r) => a + r.amount, 0n) === total &&
        verifyOpening(m.totalCommitment, total, BigInt(packet.totalBlinding)) &&
        pointHex(sumPoints(m.grantees.map((g) => g.commitment))) === m.totalCommitment,
    },
  ];
  return { ok: checks.every((c) => c.ok), batchId: m.batchId, title: m.title, foundation: m.foundation.name, network: m.network, token: m.token, total, rows, checks };
}
