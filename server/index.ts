import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GrantConsole, type GranteeInput } from './console.ts';
import { SimEngine } from './engine/sim.ts';
import { TestnetEngine, defaultTestnetConfig } from './engine/testnet.ts';
import { fileStore } from './store.ts';
import type { SettlementEngine } from './engine/types.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.LL_DATA_DIR ?? join(root, 'data');
mkdirSync(dataDir, { recursive: true });

/** Simulations saved by the first version used other commitments. Keep them, start fresh. */
function setAsideOldSimulation(ledgerFile: string) {
  if (!existsSync(ledgerFile) || JSON.parse(readFileSync(ledgerFile, 'utf8')).openings) return;
  for (const f of [ledgerFile, join(dataDir, 'console-sim.json')]) if (existsSync(f)) renameSync(f, f.replace(/\.json$/, '.v1.json'));
  console.log('Older simulation data was kept as data/*.v1.json. Starting a fresh simulation.');
}

async function makeEngine(): Promise<SettlementEngine> {
  if ((process.env.LL_ENGINE ?? 'sim') === 'testnet') return TestnetEngine.create(defaultTestnetConfig(dataDir));
  const file = join(dataDir, 'sim-ledger.json');
  setAsideOldSimulation(file);
  let sim: SimEngine;
  sim = new SimEngine(() => void sim.exportState().then((s) => writeFileSync(file, JSON.stringify(s, null, 2))));
  if (existsSync(file)) await sim.importState(JSON.parse(readFileSync(file, 'utf8')));
  return sim;
}

const engine = await makeEngine();
const gc = new GrantConsole(engine, fileStore(join(dataDir, `console-${engine.name}.json`)));

const app = express();
app.use(cors({ origin: [/^http:\/\/localhost:\d+$/, /^http:\/\/127\.0\.0\.1:\d+$/] }));
app.use(express.json({ limit: '5mb' }));
app.set('json replacer', (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown> | unknown) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.json(out ?? { ok: true });
    } catch (e) {
      next(e);
    }
  };

const origin = (req: Request) => process.env.LL_PUBLIC_URL ?? req.get('origin') ?? `http://${req.get('host')}`;

app.get('/api/status', wrap(async () => ({ engine: engine.name, network: engine.networkLabel, treasury: await gc.treasuryView() })));

app.post('/api/treasury/setup', wrap((req) => gc.setupTreasury(String(req.body.foundationName ?? ''))));
app.post('/api/treasury/fund', wrap((req) => gc.fundTreasury(BigInt(req.body.amount))));

app.get('/api/batches', wrap(() => gc.state.batches.map((b) => gc.batchSummary(b))));
app.get('/api/batches/:id', wrap((req) => gc.batchSummary(gc.batch(String(req.params.id)))));
app.post(
  '/api/batches',
  wrap((req) => {
    const grantees = (req.body.grantees ?? []) as GranteeInput[];
    return gc.batchSummary(gc.startBatch(String(req.body.title ?? ''), grantees, origin(req)));
  }),
);

app.post('/api/batches/:id/retry', wrap((req) => gc.batchSummary(gc.retryBatch(String(req.params.id)))));

// Public, so no foundation-private fields. Anyone can fetch this.
app.get(
  '/api/public/manifest/:id',
  wrap((req) => {
    const b = gc.batch(String(req.params.id));
    if (!b.manifest) throw new Error('batch not finished');
    return b.manifest;
  }),
);
app.get('/api/public/ledger', wrap(async (req) => engine.events(req.query.address ? String(req.query.address) : undefined)));

app.get('/api/claim/:id', wrap((req) => gc.claimView(String(req.params.id))));
app.post('/api/claim/:id/challenge', wrap((req) => gc.challenge(String(req.params.id))));
app.post(
  '/api/claim/:id/redeem',
  wrap((req) => {
    const { key, destination, amount, newPasskey, assertion } = req.body;
    return gc.redeem(String(req.params.id), {
      key: String(key),
      destination: String(destination ?? '').trim(),
      amount: String(amount),
      origin: origin(req),
      newPasskey,
      assertion,
    });
  }),
);

app.get('/api/backup/state', wrap(() => gc.exportState()));
app.post('/api/backup/restore', wrap((req) => gc.importState(req.body)));

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  res.status(400).json({ error: err.message });
});

const dist = join(root, 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(join(dist, 'index.html')));
}

const port = Number(process.env.PORT ?? 8787);
// Loopback only: the console holds custody keys. Put it behind real auth before exposing it.
app.listen(port, process.env.LL_HOST ?? '127.0.0.1', () => {
  console.log(`Last Look API on http://localhost:${port} · engine=${engine.name} (${engine.networkLabel})`);
});
