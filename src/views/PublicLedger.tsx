import { useEffect, useState } from 'react';
import { api, type LedgerEvent } from '../api.ts';
import { Badge, Hash, Icon, Sealed, Xlm } from '../ui.tsx';

const LABEL: Record<string, string> = {
  register: 'Account registered',
  deposit: 'Funds added',
  merge: 'Balance merged',
  transfer: 'Confidential payment',
  withdraw: 'Withdrawal',
};

/** Exactly what a block explorer shows: parties and timing, never transfer amounts. */
export function PublicLedger() {
  const [events, setEvents] = useState<LedgerEvent[] | null>(null);
  const [onlyPayments, setOnlyPayments] = useState(true);
  useEffect(() => {
    api.ledger().then(setEvents, () => setEvents([]));
  }, []);
  const shown = (events ?? []).filter((e) => !onlyPayments || e.kind === 'transfer' || e.kind === 'deposit' || e.kind === 'withdraw');

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Public ledger</h1>
          <p className="sub">What anyone looking at the blockchain can see.</p>
        </div>
        <div className="seg">
          <button className={onlyPayments ? 'on' : ''} onClick={() => setOnlyPayments(true)}>
            Money movements
          </button>
          <button className={!onlyPayments ? 'on' : ''} onClick={() => setOnlyPayments(false)}>
            All events
          </button>
        </div>
      </div>

      <div className="callout callout-brand">
        <Icon name="lock" />
        <div className="grow small">
          Confidential payments show sender and recipient but no amount. Deposits and withdrawals move funds in and out of the private
          system, so their amounts are public.
        </div>
      </div>

      <div className="card">
        {!events ? (
          <div className="empty">Loading…</div>
        ) : shown.length === 0 ? (
          <div className="empty">No activity yet.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Event</th>
                <th>From</th>
                <th>To</th>
                <th className="r">Amount</th>
                <th className="r hide-sm">Time</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.txHash + e.kind}>
                  <td>
                    <div className="cell-title">{LABEL[e.kind] ?? e.kind}</div>
                    <div className="cell-sub">
                      <Hash v={e.txHash} n={6} href={e.explorerUrl} />
                    </div>
                  </td>
                  <td>
                    <Hash v={e.from} n={5} />
                  </td>
                  <td>
                    <Hash v={e.to} n={5} />
                  </td>
                  <td className="r">{e.publicAmount ? <Xlm v={e.publicAmount} /> : e.kind === 'transfer' ? <Sealed /> : <span className="muted">—</span>}</td>
                  <td className="r hide-sm small muted">{e.at ? new Date(e.at).toLocaleTimeString() : e.ledger ? `Ledger ${e.ledger}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {events && events.some((e) => e.kind === 'transfer') && (
        <p className="small muted">
          <Badge tone="gray">tip</Badge> Pick any confidential payment and try to work out the amount. All you get is a commitment.
        </p>
      )}
    </div>
  );
}
