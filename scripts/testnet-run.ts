// Runs the whole workflow on Stellar testnet: treasury, two payments, audit, partial
// withdrawal. Resumes from saved state, so it can be run again after a failure.
//
//   pnpm testnet:run

import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GrantConsole } from '../server/console.ts';
import { fileStore } from '../server/store.ts';
import { TestnetEngine, defaultTestnetConfig } from '../server/engine/testnet.ts';
import { fetchTestnetTransfer } from '../shared/chain.ts';
import { stroopsToXlm, xlmToStroops } from '../shared/encoding.ts';
import { auditManifest } from '../shared/manifest.ts';
import { randomStellarKeypair } from '../shared/strkey.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.LL_DATA_DIR ?? join(root, 'data');
const t0 = Date.now();
const log = (s: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${s}`);

const engine = await TestnetEngine.create(defaultTestnetConfig(dataDir));
const gc = new GrantConsole(engine, fileStore(join(dataDir, 'console-testnet.json')));
log(`token ${engine.token}`);

if (!gc.state.treasury?.registeredTx) log(`treasury registered  ${(await gc.setupTreasury('Northwind Community Foundation')).txHash}`);
if (BigInt((await gc.treasuryView())!.spendable) < xlmToStroops('100') && !gc.state.batches.length)
  log(`deposited 5,000 XLM  ${(await gc.fundTreasury(xlmToStroops('5000'))).deposit.txHash}`);

let b = gc.state.batches[0];
if (!b)
  b = gc.startBatch(
    'Winter 2026 pilot grants',
    [
      { name: 'River Valley Free Clinic', amount: xlmToStroops('1250').toString() },
      { name: 'Open Maps Cooperative', amount: xlmToStroops('480').toString() },
    ],
    'http://localhost:8787',
  );
else if (b.status === 'failed') gc.retryBatch(b.batchId);
for (let seen = 0; ; await new Promise((r) => setTimeout(r, 200))) {
  for (; seen < b.steps.length; seen++) log(`${b.steps[seen].msg}  ${b.steps[seen].txHash ?? ''}`);
  if (b.status !== 'executing') break;
}
if (b.status !== 'complete') throw new Error(b.error);

const report = await auditManifest(b.manifest!, b.viewKey!, fetchTestnetTransfer);
for (const c of report.checks) log(`audit ${c.ok ? 'ok  ' : 'FAIL'} ${c.label}`);
if (!report.ok) throw new Error('audit failed');
log(`audited total ${stroopsToXlm(report.total)} XLM`);

const [claimId, key] = /#\/claim\/([^/]+)\/(.+)$/.exec(b.claimLinks![0].path)!.slice(1);
if (!gc.claimView(claimId).withdrawals.length) {
  const destination = randomStellarKeypair().publicKey;
  const w = await gc.redeem(claimId, { key, destination, amount: xlmToStroops('300').toString(), origin: 'http://localhost:8787' });
  log(`grantee withdrew 300 XLM  ${w.txHash}`);
  log(`new wallet holds ${stroopsToXlm(await engine.publicBalance(destination))} XLM (includes 10,000 from the testnet faucet)`);
}
log(`ledger shows ${(await engine.events()).length} events on our token`);
writeFileSync(join(root, 'demo', 'testnet-run.json'), JSON.stringify({ token: engine.token, manifest: b.manifest, withdrawal: gc.claimView(claimId).withdrawals[0] }, null, 2));
process.exit(0);
