import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { commit, commitHex, mod, pointFromHex, pointHex, randomScalar, sumPoints, verifyOpening } from '../shared/pedersen.ts';
import { auditManifest, buildManifest, type Manifest } from '../shared/manifest.ts';
import { decodeTransfer, type ChainTransfer } from '../shared/chain.ts';
import { decryptBackup, encryptWithPassphrase, encryptWithPrf } from '../shared/backup.ts';
import { randomBytes, stroopsToXlm, toHex, xlmToStroops } from '../shared/encoding.ts';
import { addressOfSecret, isAddress, randomStellarKeypair, signText, verifyText } from '../shared/strkey.ts';
import { Keypair } from '@stellar/stellar-sdk';

test('commitments match the protocol reference vector', () => {
  // From the SDK's circuit parity fixture.
  assert.equal(
    commitHex(0x3e8n, 0x2an),
    '195a5d8ecd032fe1696054b28f0852b5f03a613681991ace823245ab2f97ed05' +
      '0e67489ecfee0e581dce7db22a383c635886cfb616c3b3bb033bff0c46e9789e',
  );
});

test('pedersen commitments are homomorphic and binding to the opening', () => {
  const r1 = randomScalar(), r2 = randomScalar();
  assert.ok(commit(5n, r1).add(commit(7n, r2)).equals(commit(12n, mod(r1 + r2))));
  const ch = commitHex(5n, r1);
  assert.ok(verifyOpening(ch, 5n, r1));
  assert.ok(!verifyOpening(ch, 6n, r1));
  assert.ok(!verifyOpening(ch, 5n, r2));
  assert.notEqual(commitHex(100n, r1), commitHex(100n, r2));
  assert.ok(pointFromHex('0'.repeat(128)).equals(commit(0n, 0n)));
});

test('reads the commitment out of a real testnet confidential transfer', async () => {
  const f = JSON.parse(readFileSync(new URL('./fixtures/testnet-transfer.json', import.meta.url), 'utf8'));
  const net = 'Test SDF Network ; September 2015';
  const t = await decodeTransfer(f.envelope_xdr, net, f.hash, f.successful);
  assert.equal(t.contract, 'CA642WUED6PACAQGVKSXND3DRSXGR7DP2L7TRHZORPWEPNRVGGN4L4ED');
  assert.equal(t.from, 'GDEETEKY4HF2O6T2PGPMKA6XJKPAVKGQKSYSNK46SC7SSLP3CD77CHRA');
  assert.equal(t.to, 'GDSO4MAKHUUDBY7MNL4TIJ3QF4E4SMGWCABARWDU63I3QV6VDJRNCLIU');
  pointFromHex(t.commitment).assertValidity(); // on our curve, so our curve is the token's
  await assert.rejects(decodeTransfer(f.envelope_xdr, net, '0'.repeat(64), true), /does not match its hash/);
});

test('stellar keys and signatures agree with the Stellar SDK', () => {
  const k = randomStellarKeypair();
  assert.equal(Keypair.fromSecret(k.secret).publicKey(), k.publicKey);
  assert.equal(addressOfSecret(k.secret), k.publicKey);
  assert.ok(isAddress(k.publicKey));
  const typo = k.publicKey.slice(0, -1) + (k.publicKey.endsWith('A') ? 'B' : 'A');
  assert.ok(!isAddress(typo));
  const sig = toHex(signText(k.secret, 'hello'));
  assert.ok(verifyText(k.publicKey, 'hello', sig));
  assert.ok(!verifyText(k.publicKey, 'hullo', sig));
});

test('amount parsing', () => {
  assert.equal(xlmToStroops('12.5'), 125_000_000n);
  assert.equal(stroopsToXlm(125_000_000n), '12.5');
  assert.throws(() => xlmToStroops('1.12345678'));
});

async function demoBatch(amounts = ['2500', '1200.5', '800']) {
  const treasury = randomStellarKeypair();
  const ledger = new Map<string, ChainTransfer>();
  const payments = amounts.map((a, i) => {
    const amount = xlmToStroops(a);
    const blinding = randomScalar();
    const p = { name: `G${i}`, address: randomStellarKeypair().publicKey, txHash: toHex(randomBytes(32)), commitment: commitHex(amount, blinding), amount, blinding };
    ledger.set(p.txHash, { successful: true, contract: 'CTOKEN', from: treasury.publicKey, to: p.address, commitment: p.commitment });
    return p;
  });
  const input = {
    batchId: 'b-test',
    title: 'Q1 grants',
    foundation: { name: 'Test Foundation', address: treasury.publicKey },
    network: 'testnet' as const,
    token: 'CTOKEN',
    payments,
    sign: (t: string) => toHex(signText(treasury.secret, t)),
  };
  const built = await buildManifest(input);
  return { ...built, input, ledger, lookup: async (h: string) => ledger.get(h) ?? null };
}
const failed = (r: { checks: { ok: boolean; label: string }[] }) => r.checks.filter((c) => !c.ok).map((c) => c.label);

test('manifest leaks no amounts and audits clean with the view key', async () => {
  const { manifest, viewKey, lookup } = await demoBatch();
  assert.ok(!JSON.stringify(manifest).includes('25000000000'));
  const report = await auditManifest(manifest, viewKey, lookup);
  assert.ok(report.ok, JSON.stringify(report.checks));
  assert.equal(report.total, xlmToStroops('4500.5'));
  assert.deepEqual(report.rows.map((r) => r.amount), [xlmToStroops('2500'), xlmToStroops('1200.5'), xlmToStroops('800')]);
});

test('audit catches a foundation that signs numbers the ledger does not back', async () => {
  const { input, lookup } = await demoBatch();
  // Honest-looking record, correctly signed, but one amount and commitment were swapped.
  const amount = xlmToStroops('1');
  const blinding = randomScalar();
  input.payments[1] = { ...input.payments[1], amount, blinding, commitment: commitHex(amount, blinding) };
  const lie = await buildManifest(input);
  const r = await auditManifest(lie.manifest, lie.viewKey, lookup);
  assert.equal(r.ok, false);
  assert.equal(r.rows[1].ledger, 'mismatch');
  assert.equal(failed(r).length, 1);
});

test('audit catches missing, failed, foreign-token and duplicate transactions', async () => {
  for (const change of [
    (l: Map<string, ChainTransfer>, h: string) => void l.delete(h),
    (l: Map<string, ChainTransfer>, h: string) => void l.set(h, { ...l.get(h)!, successful: false }),
    (l: Map<string, ChainTransfer>, h: string) => void l.set(h, { ...l.get(h)!, contract: 'COTHER' }),
  ]) {
    const d = await demoBatch();
    change(d.ledger, d.manifest.grantees[0].txHash);
    assert.equal((await auditManifest(d.manifest, d.viewKey, d.lookup)).ok, false);
  }
  const d = await demoBatch();
  d.input.payments.push(d.input.payments[0]);
  const dup = await buildManifest(d.input);
  assert.deepEqual(failed(await auditManifest(dup.manifest, dup.viewKey, d.lookup)), ['No transaction is counted twice']);
});

test('audit detects an edited record', async () => {
  const { manifest, viewKey, lookup } = await demoBatch();
  const edited: Manifest = structuredClone(manifest);
  edited.grantees[0].name = 'Someone else';
  assert.match(failed(await auditManifest(edited, viewKey, lookup))[0], /unaltered and signed/);
});

test('wrong view key cannot open the audit packet', async () => {
  const a = await demoBatch();
  const b = await demoBatch();
  await assert.rejects(auditManifest(a.manifest, b.viewKey, a.lookup), /decryption failed/);
});

test('total commitment equals sum of grantee commitments', async () => {
  const { manifest } = await demoBatch();
  assert.equal(pointHex(sumPoints(manifest.grantees.map((g) => g.commitment))), manifest.totalCommitment);
});

test('opening backup round-trips with passphrase and PRF', async () => {
  const state = { treasury: { v: '123', r: '456' } };
  const f = await encryptWithPassphrase(state, 'correct horse battery', 1000);
  assert.deepEqual(await decryptBackup(f, { passphrase: 'correct horse battery' }), state);
  await assert.rejects(decryptBackup(f, { passphrase: 'wrong passphrase!!' }));
  const prf = randomBytes(32);
  const g = await encryptWithPrf(state, prf, 'cred', 'salt');
  assert.deepEqual(await decryptBackup(g, { prfOutput: prf }), state);
  await assert.rejects(decryptBackup(g, { prfOutput: randomBytes(32) }));
});
