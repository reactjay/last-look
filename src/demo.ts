// The public demo: the same console and simulated ledger, running inside the visitor's
// browser and saved in its localStorage. No server, and nothing shared between visitors.
import { GrantConsole } from '../server/console.ts';
import { SimEngine } from '../server/engine/sim.ts';
import type { Batch, ClaimView, LedgerEvent, Status, api as HttpApi } from './api.ts';

const CONSOLE = 'lastlook.demo.console';
const LEDGER = 'lastlook.demo.ledger';

function boot() {
  const engine: SimEngine = new SimEngine(() => localStorage.setItem(LEDGER, JSON.stringify(engine.snapshot())));
  const saved = localStorage.getItem(LEDGER);
  if (saved) engine.restore(JSON.parse(saved));
  const gc = new GrantConsole(engine, {
    load: () => localStorage.getItem(CONSOLE),
    save: (json) => localStorage.setItem(CONSOLE, json),
  });
  return { engine, gc };
}
let d = boot();
// Claim links open in another tab: pick up what it changed.
addEventListener('storage', (e) => {
  if ((e.key === CONSOLE || e.key === LEDGER) && !d.gc.state.batches.some((b) => b.status === 'executing')) d = boot();
});

/** Same shape as an HTTP reply: a copy, never a live reference. */
const reply = async <T>(v: unknown): Promise<T> => JSON.parse(JSON.stringify((await v) ?? { ok: true })) as T;

export const demoApi: typeof HttpApi = {
  status: async () => reply<Status>({ engine: 'sim', network: 'Simulated ledger (this browser)', treasury: await d.gc.treasuryView() }),
  setup: async (name) => reply(d.gc.setupTreasury(name)),
  fund: async (amount) => reply(d.gc.fundTreasury(amount)),
  batches: async () => reply<Batch[]>(d.gc.state.batches.map((b) => d.gc.batchSummary(b))),
  batch: async (id) => reply<Batch>(d.gc.batchSummary(d.gc.batch(id))),
  createBatch: async (title, grantees) => reply<Batch>(d.gc.batchSummary(d.gc.startBatch(title, grantees, location.origin))),
  manifest: async (id) => {
    const m = d.gc.batch(id).manifest;
    if (!m) throw new Error('batch not finished');
    return reply(m);
  },
  ledger: async () => reply<LedgerEvent[]>(d.engine.events()),
  retryBatch: async (id) => reply<Batch>(d.gc.batchSummary(d.gc.retryBatch(id))),
  claimView: async (id) => reply<ClaimView>(d.gc.claimView(id)),
  challenge: async (id) => reply(d.gc.challenge(id)),
  redeem: async (id, body) => reply(d.gc.redeem(id, { ...body, origin: location.origin })),
  backupState: async () => reply(d.gc.exportState()),
  restore: async (state) => reply(d.gc.importState(state as never)),
};
