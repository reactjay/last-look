import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { GrantConsole } from '../server/console.ts';
import { fileStore } from '../server/store.ts';
import { SimEngine } from '../server/engine/sim.ts';
import { auditManifest } from '../shared/manifest.ts';
import { openClaim, withdrawChallenge } from '../shared/claim.ts';
import { toB64u, xlmToStroops } from '../shared/encoding.ts';

const ORIGIN = 'http://localhost:5173';
const tmp = () => join(mkdtempSync(join(tmpdir(), 'll-')), 'console.json');
const x = (s: string) => xlmToStroops(s);
const GRANTEES = [
  { name: 'River Clinic', amount: x('1500').toString() },
  { name: 'Open Maps Co-op', amount: x('750.25').toString() },
];

async function waitFor(gc: GrantConsole, id: string) {
  for (let i = 0; i < 400; i++) {
    const b = gc.batch(id);
    if (b.status !== 'executing') return b;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timeout');
}

async function funded(engine = new SimEngine(), dir = tmp()) {
  const gc = new GrantConsole(engine, fileStore(dir));
  await gc.setupTreasury('Northwind Foundation');
  await gc.fundTreasury(x('5000'));
  return { gc, engine, dir };
}

async function paidBatch() {
  const env = await funded();
  const b = await waitFor(env.gc, env.gc.startBatch('Spring cycle', GRANTEES, ORIGIN).batchId);
  assert.equal(b.status, 'complete', b.error);
  const links = b.claimLinks!.map((l) => /#\/claim\/([^/]+)\/(.+)$/.exec(l.path)!.slice(1) as [string, string]);
  return { ...env, b, links };
}

const lookupIn = (engine: SimEngine) => async (h: string) => {
  const e = (await engine.events()).find((v) => v.txHash === h);
  return e ? { successful: true, contract: '', from: e.from!, to: e.to!, commitment: e.commitment! } : null;
};

test('end to end: setup → fund → batch → audit', async () => {
  const { gc, engine, b } = await paidBatch();
  const transfers = (await engine.events()).filter((e) => e.kind === 'transfer');
  assert.equal(transfers.length, 2);
  assert.ok(transfers.every((t) => t.publicAmount === undefined && t.commitment));

  const report = await auditManifest(b.manifest!, b.viewKey!, lookupIn(engine));
  assert.ok(report.ok, JSON.stringify(report.checks));
  assert.equal(report.total, x('2250.25'));
  assert.equal((await gc.treasuryView())!.spendable, (x('5000') - x('2250.25')).toString());

  // Custody keys never reach the UI payload.
  const ui = JSON.stringify(gc.batchSummary(b));
  assert.ok(!/"S[A-Z2-7]{55}"/.test(ui) && !ui.includes('blinding'));
});

test('grantee withdraws in parts; the claim page payload hides the amount', async () => {
  const { gc, engine, links } = await paidBatch();
  const [id, key] = links[1];
  const view = gc.claimView(id);
  assert.ok(!JSON.stringify(view).includes(x('750.25').toString()));
  assert.equal((await openClaim(id, view.sealed, key)).amount, x('750.25').toString());
  await assert.rejects(openClaim(links[0][0], gc.claimView(links[0][0]).sealed, key), /decryption failed/);

  const destination = Keypair.random().publicKey();
  const go = (amount: string, k = key) => gc.redeem(id, { key: k, destination, amount: x(amount).toString(), origin: ORIGIN });
  await go('100');
  assert.equal(await engine.publicBalance(destination), x('100'));
  assert.equal(gc.claimView(id).done, false);
  await assert.rejects(go('700'), /more than what is left/);
  await assert.rejects(go('1', links[0][1]), /decryption failed/);
  // Two at once: only one can win.
  const both = await Promise.allSettled([go('650.25'), go('650.25')]);
  assert.deepEqual(both.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.equal(await engine.publicBalance(destination), x('750.25'));
  assert.equal(gc.claimView(id).done, true);
});

test('after a passkey is bound, the link alone cannot withdraw', async () => {
  const { gc, links } = await paidBatch();
  const [id, key] = links[0];
  const destination = Keypair.random().publicKey();
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const passkey = { credentialId: 'Y3JlZA', publicKey: toB64u(publicKey.export({ format: 'der', type: 'spki' })) };
  const base = { key, destination, origin: ORIGIN };
  await gc.redeem(id, { ...base, amount: '100', newPasskey: passkey });
  await assert.rejects(gc.redeem(id, { ...base, amount: '100' }), /Approve this withdrawal/);

  const assertion = async (o: { amount?: string; origin?: string; flags?: number } = {}) => {
    const { nonce } = gc.challenge(id);
    const challenge = await withdrawChallenge({ claimId: id, destination, amount: o.amount ?? '100', nonce });
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: toB64u(challenge), origin: o.origin ?? ORIGIN }));
    const sha = (d: Buffer | string) => createHash('sha256').update(d).digest();
    const auth = Buffer.concat([sha('localhost'), Buffer.from([o.flags ?? 5, 0, 0, 0, 1])]);
    const signature = sign('sha256', Buffer.concat([auth, sha(clientData)]), privateKey);
    return { credentialId: 'Y3JlZA', clientDataJSON: toB64u(clientData), authenticatorData: toB64u(auth), signature: toB64u(signature) };
  };
  await assert.rejects(gc.redeem(id, { ...base, amount: '200', assertion: await assertion() }), /approved something else/);
  await assert.rejects(gc.redeem(id, { ...base, amount: '100', assertion: await assertion({ origin: 'https://evil.example' }) }), /wrong site/);
  await assert.rejects(gc.redeem(id, { ...base, amount: '100', assertion: await assertion({ flags: 1 }) }), /not verified/);
  const bad = await assertion();
  bad.signature = toB64u(sign('sha256', Buffer.from('x'), privateKey));
  await assert.rejects(gc.redeem(id, { ...base, amount: '100', assertion: bad }), /bad signature/);
  const good = await assertion();
  await gc.redeem(id, { ...base, amount: '100', assertion: good });
  await assert.rejects(gc.redeem(id, { ...base, amount: '100', assertion: good }), /Approve this withdrawal/); // no replay
});

test('a batch that dies after sending is finished without paying twice', async () => {
  const engine = new SimEngine();
  const { gc, dir } = await funded(engine);
  // The second transfer lands on the ledger, but the reply never arrives.
  const real = engine.transfer.bind(engine);
  let n = 0;
  engine.transfer = async (...a) => {
    const r = await real(...a);
    if (++n === 2) throw new Error('connection lost');
    return r;
  };
  const id = gc.startBatch('Interrupted', GRANTEES, ORIGIN).batchId;
  assert.equal((await waitFor(gc, id)).status, 'failed');
  engine.transfer = real;

  const again = new GrantConsole(engine, fileStore(dir)); // restarted from disk
  again.retryBatch(id);
  const b = await waitFor(again, id);
  assert.equal(b.status, 'complete', b.error);
  assert.equal((await engine.events()).filter((e) => e.kind === 'transfer').length, 2);
  assert.equal((await engine.balance(again.state.treasury!)).spendable, x('5000') - x('2250.25'));
  assert.ok((await auditManifest(b.manifest!, b.viewKey!, lookupIn(engine))).ok);
});

test('backup restores into an empty console, and claims still work', async () => {
  const { gc, links } = await paidBatch();
  const backup = JSON.parse(JSON.stringify(await gc.exportState()));
  const engine = new SimEngine();
  const fresh = new GrantConsole(engine, fileStore(tmp()));
  await fresh.importState(backup);
  assert.equal((await fresh.treasuryView())!.spendable, (await gc.treasuryView())!.spendable);
  const destination = Keypair.random().publicKey();
  await fresh.redeem(links[0][0], { key: links[0][1], destination, amount: x('10').toString(), origin: ORIGIN });
  assert.equal(await engine.publicBalance(destination), x('10'));
  assert.throws(() => fresh.importState({ ...backup, console: { batches: [] } }), /older version/);
});

test('batch larger than treasury fails cleanly', async () => {
  const gc = new GrantConsole(new SimEngine(), fileStore(tmp()));
  await gc.setupTreasury('Tiny Fund');
  await gc.fundTreasury(10n);
  const b = await waitFor(gc, gc.startBatch('x', [{ name: 'A', amount: '11' }], ORIGIN).batchId);
  assert.equal(b.status, 'failed');
  assert.match(b.error!, /below the batch total/);
});
