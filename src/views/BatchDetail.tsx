import { useEffect, useState } from 'react';
import { api, type Batch } from '../api.ts';
import { Badge, Button, Copy, download, Err, go, Hash, Icon, Sealed, StatusBadge, useAsync, Xlm } from '../ui.tsx';

export function BatchDetail({ id }: { id: string }) {
  const [b, setB] = useState<Batch | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<'private' | 'public'>('private');
  const [showKey, setShowKey] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const retry = useAsync();

  useEffect(() => {
    let alive = true;
    const tick = () => api.batch(id).then((x) => alive && setB(x), (e) => alive && setErr(e.message));
    void tick();
    const t = setInterval(tick, 1500);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [id]);

  if (err) return <div className="page err">{err}</div>;
  if (!b) return <div className="page muted">Loading…</div>;

  const m = b.manifest;
  const expectedSteps = b.granteeCount * 2 + 1;
  const pct = b.status === 'complete' ? 100 : Math.min(95, Math.round((b.steps.length / expectedSteps) * 100));
  const isTestnet = m?.network === 'testnet';
  const names = m ? m.grantees.map((g) => g.name) : (b.names ?? []);

  return (
    <div className="page">
      <div>
        <div className="crumb">
          <a href="#/">Overview</a> / Batch
        </div>
        <div className="page-head">
          <div>
            <div className="row" style={{ gap: 10 }}>
              <h1>{b.title}</h1>
              <StatusBadge status={b.status} />
            </div>
            <p className="sub">
              {new Date(b.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · {b.granteeCount} grantees ·{' '}
              <Xlm v={b.total} />
            </p>
          </div>
        </div>
      </div>

      {b.status !== 'complete' && (
        <div className="card">
          <div className="card-head">
            <div>
              <h2>{b.status === 'failed' ? 'Batch failed' : 'Sending payments…'}</h2>
              <p>{b.status === 'failed' ? b.error : b.steps.at(-1)?.msg ?? 'Starting'}</p>
            </div>
            {b.status === 'failed' ? (
              <Button variant="primary" size="sm" disabled={retry.busy} onClick={() => retry.run(async () => setB(await api.retryBatch(id)))}>
                Retry
              </Button>
            ) : (
              <span className="small muted">{pct}%</span>
            )}
          </div>
          <div style={{ padding: '14px 22px 0' }}>
            <div className="progress">
              <div style={{ width: `${pct}%`, background: b.status === 'failed' ? 'var(--red)' : undefined }} />
            </div>
          </div>
          <Timeline batch={b} />
          {b.status === 'failed' && (
            <div className="card-foot">
              <span className="small text-2">Retrying checks the ledger first, so nobody gets paid twice.</span>
              <Err e={retry.error} />
            </div>
          )}
        </div>
      )}

      {m && (
        <div className="grid-side">
          <div className="card">
            <div className="card-head">
              <div>
                <h2>Grantees</h2>
                <p>
                  {b.claimed} of {b.granteeCount} claimed
                </p>
              </div>
              <div className="seg" role="tablist">
                <button className={view === 'private' ? 'on' : ''} onClick={() => setView('private')}>
                  <Icon name="eye" size={14} /> Your view
                </button>
                <button className={view === 'public' ? 'on' : ''} onClick={() => setView('public')}>
                  <Icon name="globe" size={14} /> Public view
                </button>
              </div>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>Grantee</th>
                  <th className="r">Amount</th>
                  <th>{view === 'private' ? 'Status' : 'Transaction'}</th>
                  {view === 'private' && <th className="r">Claim link</th>}
                </tr>
              </thead>
              <tbody>
                {names.map((name, i) => {
                  const g = m.grantees[i];
                  const state = b.claimStatus?.[i];
                  const claimed = state === 'claimed';
                  const link = b.claimLinks?.[i]?.path;
                  return (
                    <tr key={i}>
                      <td>
                        <div className="cell-title">{name}</div>
                        <div className="cell-sub">
                          <Hash v={g.address} n={5} />
                        </div>
                      </td>
                      <td className="r">{view === 'private' && b.amounts ? <Xlm v={b.amounts[i]} /> : <Sealed />}</td>
                      <td>
                        {view === 'private' ? (
                          claimed ? <Badge tone="green" icon="check">Withdrawn</Badge> : state === 'partial' ? <Badge tone="brand">Part withdrawn</Badge> : <Badge tone="amber">Waiting</Badge>
                        ) : (
                          <Hash v={g.txHash} n={6} href={isTestnet ? `https://stellar.expert/explorer/testnet/tx/${g.txHash}` : undefined} />
                        )}
                      </td>
                      {view === 'private' && <td className="r">{link && !claimed && <Copy text={link} label="Copy link" />}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {view === 'public' && (
              <div className="card-foot">
                <span className="small text-2">
                  Outsiders see who got paid and the transaction, but no amount. A grantee who later withdraws to a regular wallet makes that withdrawal public.
                </span>
              </div>
            )}
          </div>

          <div className="stack">
            <div className="card">
              <div className="card-pad stack">
                <div className="spread">
                  <h2 className="row" style={{ gap: 8 }}>
                    <Icon name="key" /> Auditor key
                  </h2>
                  <Badge tone="amber">Private</Badge>
                </div>
                <p className="small text-2">
                  Give this to your auditor. It shows them every amount in this batch and proves the total adds up. It can't move funds.
                </p>
                <div className="keybox">{showKey ? b.viewKey : `llvk1_${'•'.repeat(28)}`}</div>
                <div className="row">
                  <Copy text={b.viewKey!} label="Copy key" />
                  <Button size="sm" variant="ghost" onClick={() => setShowKey((x) => !x)}>
                    {showKey ? 'Hide' : 'Show'}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => { sessionStorage.setItem('ll.prefillKey', b.viewKey!); go(`/audit/${b.batchId}`); }}>
                    Test it <Icon name="arrowRight" size={13} />
                  </Button>
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-pad stack">
                <div className="spread">
                  <h2 className="row" style={{ gap: 8 }}>
                    <Icon name="file" /> Public record
                  </h2>
                  <Badge tone="gray">Public</Badge>
                </div>
                <p className="small text-2">
                  Grantees and transactions with no amounts, signed by your treasury key. Publish it with your annual report.
                </p>
                <div className="row">
                  <Button size="sm" icon="download" onClick={() => download(`batch-${b.batchId}.json`, m)}>
                    Download
                  </Button>
                  <Copy text={`${location.origin}/api/public/manifest/${b.batchId}`} label="Copy URL" variant="ghost" />
                </div>
                <div className="small muted">
                  Fingerprint <span className="mono">{m.digest.slice(0, 16)}</span>
                </div>
              </div>
            </div>

            <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setShowLog((x) => !x)}>
              {showLog ? 'Hide' : 'Show'} activity log ({b.steps.length})
            </button>
            {showLog && (
              <div className="card">
                <Timeline batch={b} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Timeline({ batch: b }: { batch: Batch }) {
  return (
    <ol className="timeline">
      {b.steps.map((s, i) => (
        <li key={i} className={b.status === 'failed' && i === b.steps.length - 1 ? 'fail' : ''}>
          <span className="tdot" />
          <span>{s.msg}</span>
          <span className="small muted">{new Date(s.at).toLocaleTimeString()}</span>
        </li>
      ))}
      {b.status === 'executing' && (
        <li className="live">
          <span className="tdot" />
          <span className="muted">Working…</span>
          <span />
        </li>
      )}
    </ol>
  );
}
