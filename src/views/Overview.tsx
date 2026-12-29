import { useEffect, useState } from 'react';
import { api, type Batch, type Status } from '../api.ts';
import { xlmToStroops } from '../../shared/encoding.ts';
import { Badge, Button, Err, go, Hash, Icon, Modal, StatusBadge, useAsync, Xlm } from '../ui.tsx';
import { backupDone, storedPasskey } from '../passkey.ts';

export function Overview({ status, refresh }: { status: Status | null; refresh: () => void }) {
  const [batches, setBatches] = useState<Batch[] | null>(null);
  const [funding, setFunding] = useState(false);

  useEffect(() => {
    const load = () => api.batches().then(setBatches, () => {});
    void load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, []);

  if (!status) return <div className="page muted">Loading…</div>;
  if (!status.treasury) return <Onboarding status={status} refresh={refresh} />;

  const t = status.treasury;
  const funded = BigInt(t.spendable) + BigInt(t.receiving) > 0n || (batches?.length ?? 0) > 0;
  const steps = [
    { title: 'Create treasury', body: 'Confidential balance registered', done: true },
    { title: 'Add funds', body: 'Move XLM into the confidential balance', done: funded, action: () => setFunding(true), cta: 'Add funds' },
    { title: 'Protect your keys', body: 'Passkey and encrypted backup', done: !!storedPasskey() && backupDone(), action: () => go('/security'), cta: 'Set up' },
    { title: 'Send first batch', body: 'Pay grantees privately', done: (batches?.length ?? 0) > 0, action: () => go('/new'), cta: 'New batch' },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const current = steps.findIndex((s) => !s.done);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{t.foundationName}</h1>
          <p className="sub">
            Treasury <Hash v={t.address} />
          </p>
        </div>
        <div className="row">
          <Button icon="plus" onClick={() => setFunding(true)}>
            Add funds
          </Button>
          <Button variant="primary" icon="send" onClick={() => go('/new')}>
            New batch
          </Button>
        </div>
      </div>

      {doneCount < steps.length && (
        <div className="card">
          <div className="card-head">
            <div>
              <h2>Get set up</h2>
              <p>
                {doneCount} of {steps.length} complete
              </p>
            </div>
            <div className="progress" style={{ width: 160 }}>
              <div style={{ width: `${(doneCount / steps.length) * 100}%` }} />
            </div>
          </div>
          <div className="checklist">
            {steps.map((s, i) => (
              <div key={s.title} className={`check-item ${s.done ? 'done' : i === current ? 'current' : ''}`}>
                <span className="check-num">{s.done ? <Icon name="check" size={13} /> : i + 1}</span>
                <h3>{s.title}</h3>
                <p>{s.body}</p>
                {!s.done && i === current && s.action && (
                  <div>
                    <Button size="sm" variant="primary" onClick={s.action}>
                      {s.cta}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card stats">
        <div className="stat">
          <div className="stat-label">
            <Icon name="lock" size={14} /> Available to disburse
          </div>
          <div className="stat-value">
            <Xlm v={BigInt(t.spendable) + BigInt(t.receiving)} />
          </div>
          <div className="stat-hint">Hidden on-chain</div>
        </div>
        <div className="stat">
          <div className="stat-label">
            <Icon name="send" size={14} /> Disbursed
          </div>
          <div className="stat-value">
            <Xlm v={(batches ?? []).filter((b) => b.status === 'complete').reduce((a, b) => a + BigInt(b.total), 0n)} />
          </div>
          <div className="stat-hint">
            {(batches ?? []).filter((b) => b.status === 'complete').reduce((a, b) => a + b.granteeCount, 0)} grantees paid
          </div>
        </div>
        <div className="stat">
          <div className="stat-label">
            <Icon name="wallet" size={14} /> Public wallet
          </div>
          <div className="stat-value">
            <Xlm v={t.publicBalance} />
          </div>
          <div className="stat-hint">Regular XLM, visible to anyone</div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h2>Batches</h2>
            <p>Each batch pays a group of grantees in one go</p>
          </div>
        </div>
        {batches && batches.length === 0 ? (
          <div className="empty">
            <div className="empty-icon">
              <Icon name="send" size={20} />
            </div>
            <div>
              <div className="text-2" style={{ fontWeight: 550 }}>
                No batches yet
              </div>
              <div className="small">Grantee names go public. Amounts stay private.</div>
            </div>
            <Button variant="primary" icon="plus" onClick={() => go('/new')}>
              Create your first batch
            </Button>
          </div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Batch</th>
                <th className="hide-sm">Date</th>
                <th>Claimed</th>
                <th className="r">Total</th>
                <th className="r">Status</th>
              </tr>
            </thead>
            <tbody>
              {(batches ?? []).map((b) => (
                <tr key={b.batchId} className="link" onClick={() => go(`/batch/${b.batchId}`)}>
                  <td>
                    <div className="cell-title">{b.title}</div>
                    <div className="cell-sub">{b.granteeCount} grantees</div>
                  </td>
                  <td className="hide-sm text-2">{new Date(b.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                  <td>
                    <div className="row" style={{ gap: 10 }}>
                      <div className="progress" style={{ width: 64 }}>
                        <div style={{ width: `${(b.claimed / b.granteeCount) * 100}%`, background: 'var(--green)' }} />
                      </div>
                      <span className="small text-2">
                        {b.claimed}/{b.granteeCount}
                      </span>
                    </div>
                  </td>
                  <td className="r">
                    <Xlm v={b.total} />
                  </td>
                  <td className="r">
                    <StatusBadge status={b.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {funding && <FundModal engine={status.engine} onClose={() => setFunding(false)} onDone={refresh} />}
    </div>
  );
}

function FundModal({ onClose, onDone, engine }: { onClose: () => void; onDone: () => void; engine: string }) {
  const [amt, setAmt] = useState('5000');
  const a = useAsync();
  let valid = true;
  try {
    valid = xlmToStroops(amt) > 0n;
  } catch {
    valid = false;
  }
  return (
    <Modal
      title="Add funds"
      sub="Move XLM from your public wallet into the confidential balance."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!valid || a.busy}
            onClick={() =>
              a.run(async () => {
                await api.fund(xlmToStroops(amt));
                onDone();
                onClose();
              })
            }
          >
            {a.busy ? 'Adding…' : 'Add funds'}
          </Button>
        </>
      }
    >
      <label className="field">
        <span>Amount</span>
        <div className="input-affix">
          <input className="input" value={amt} onChange={(e) => setAmt(e.target.value)} inputMode="decimal" autoFocus />
          <span className="affix">XLM</span>
        </div>
      </label>
      <div className="callout callout-brand">
        <Icon name="globe" />
        <div className="grow small">
          The deposit amount is public, like announcing the size of a grant pool. How you split it between grantees stays private.
        </div>
      </div>
      {engine === 'testnet' && <p className="small muted">Testnet accounts start with 10,000 XLM from friendbot.</p>}
      <Err e={a.error} />
    </Modal>
  );
}

function Onboarding({ status, refresh }: { status: Status; refresh: () => void }) {
  const [name, setName] = useState('');
  const a = useAsync();
  return (
    <div className="page narrow" style={{ paddingTop: 64 }}>
      <div className="stack" style={{ gap: 8, textAlign: 'center', alignItems: 'center' }}>
        <span className="logo-mark" style={{ width: 44, height: 44, borderRadius: 12 }}>
          <Icon name="eye" size={22} />
        </span>
        <h1 style={{ fontSize: 28, marginTop: 12 }}>Pay grantees publicly. Keep amounts private.</h1>
        <p className="text-2" style={{ maxWidth: 480 }}>
          Last Look uses Stellar confidential tokens. Everyone can see who you paid. The amount is only for you, the grantee and your auditor.
        </p>
      </div>

      <div className="grid2" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 8 }}>
        <div className="card card-pad stack-sm">
          <Badge tone="gray" icon="globe">
            Public
          </Badge>
          <div className="small text-2">Your foundation, each grantee's name, and when they were paid</div>
        </div>
        <div className="card card-pad stack-sm">
          <Badge tone="brand" icon="lock">
            Private
          </Badge>
          <div className="small text-2">How much each grantee got, and your remaining balance</div>
        </div>
      </div>

      <div className="card">
        <div className="card-pad stack">
          <label className="field">
            <span>Organization name</span>
            <input className="input" placeholder="e.g. Northwind Community Foundation" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            <small>Shown to grantees and in every public batch record.</small>
          </label>
          <Err e={a.error} />
          <Button
            variant="primary"
            size="lg"
            block
            disabled={!name.trim() || a.busy}
            onClick={() =>
              a.run(async () => {
                await api.setup(name);
                refresh();
              })
            }
          >
            {a.busy ? (status.engine === 'testnet' ? 'Generating proof…' : 'Creating…') : 'Create confidential treasury'}
          </Button>
        </div>
      </div>
    </div>
  );
}
