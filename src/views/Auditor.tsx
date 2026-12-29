import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { fetchTestnetTransfer, type ChainTransfer } from '../../shared/chain.ts';
import { auditManifest, type AuditReport, type Manifest } from '../../shared/manifest.ts';
import sample from '../testnet-sample.json';
import { Badge, Button, download, Err, Hash, Icon, useAsync, Xlm } from '../ui.tsx';

/** Testnet payments are read straight from Stellar; simulated ones from the local ledger. */
async function ledgerFor(m: Manifest): Promise<(txHash: string) => Promise<ChainTransfer | null>> {
  if (m.network === 'testnet') return fetchTestnetTransfer;
  const events = await api.ledger();
  return async (txHash) => {
    const e = events.find((x) => x.txHash === txHash && x.kind === 'transfer');
    return e ? { successful: true, contract: '', from: e.from!, to: e.to!, commitment: e.commitment! } : null;
  };
}

export function Auditor({ initialBatch }: { initialBatch?: string }) {
  const [batchId, setBatchId] = useState(initialBatch ?? '');
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [viewKey, setViewKey] = useState(() => {
    const k = sessionStorage.getItem('ll.prefillKey') ?? '';
    sessionStorage.removeItem('ll.prefillKey');
    return k;
  });
  const [report, setReport] = useState<AuditReport | null>(null);
  const a = useAsync();

  // A view key carries its batch id, so pasting one is enough to locate the batch.
  useEffect(() => {
    const m = /^llvk1_([A-Za-z0-9-]+)_/.exec(viewKey.trim());
    if (m && m[1] !== manifest?.batchId) {
      setBatchId(m[1]);
      api.manifest(m[1]).then(setManifest, () => {});
    }
  }, [viewKey]);

  useEffect(() => {
    if (initialBatch) void api.manifest(initialBatch).then(setManifest, () => {});
  }, [initialBatch]);

  const verify = () =>
    a.run(async () => {
      let mf = manifest;
      if (!mf || mf.batchId !== batchId.trim()) mf = await api.manifest(batchId.trim());
      setManifest(mf);
      // Runs in this browser. The key is never sent anywhere.
      setReport(await auditManifest(mf, viewKey, await ledgerFor(mf)));
    });

  const loadFile = (f: File) =>
    a.run(async () => {
      const m = JSON.parse(await f.text()) as Manifest;
      setManifest(m);
      setBatchId(m.batchId);
    });

  if (report)
    return (
      <div className="page" style={{ maxWidth: 880 }}>
        <div className="page-head">
          <div>
            <div className="crumb">
              <a href="#/audit" onClick={() => setReport(null)}>
                Audit
              </a>{' '}
              / Report
            </div>
            <h1>{report.title}</h1>
            <p className="sub">
              {report.foundation} · treasury <Hash v={manifest!.foundation.address} n={6} href={report.network === 'testnet' ? `https://stellar.expert/explorer/testnet/account/${manifest!.foundation.address}` : undefined} />
            </p>
          </div>
          <div className="row">
            <Button icon="download" onClick={() => download(`audit-${report.batchId}.json`, { ...report, verifiedAt: new Date().toISOString() })}>
              Export report
            </Button>
            <Button variant="ghost" onClick={() => setReport(null)}>
              New audit
            </Button>
          </div>
        </div>

        <div className="card">
          <div className={`verdict ${report.ok ? 'ok' : 'bad'}`}>
            <div className="verdict-icon">
              <Icon name={report.ok ? 'shield' : 'x'} size={22} />
            </div>
            <div style={{ flex: 1 }}>
              <h2 style={{ fontSize: 17 }}>{report.ok ? 'Verified' : 'Verification failed'}</h2>
              <p className="small text-2">
                {report.ok ? report.network === 'testnet'
                    ? 'Every amount matches its payment on Stellar testnet, and the total adds up.'
                    : 'Every amount matches its payment on the simulated ledger, and the total adds up.' : 'One or more checks failed. See the details below.'}
              </p>
            </div>
            <div className="r">
              <div className="small muted">Total disbursed</div>
              <div style={{ fontSize: 22, fontWeight: 650 }}>
                <Xlm v={report.total} />
              </div>
            </div>
          </div>
          <div className="card-pad" style={{ paddingTop: 6, paddingBottom: 6 }}>
            <ul className="checks">
              {report.checks.map((c) => (
                <li key={c.label}>
                  <span className={`tick ${c.ok ? 'ok' : 'bad'}`}>
                    <Icon name={c.ok ? 'check' : 'x'} size={12} />
                  </span>
                  <span style={{ flex: 1 }}>{c.label}</span>
                  {!c.ok && c.detail && <span className="small err">{c.detail}</span>}
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>Per-grantee amounts</h2>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th>Grantee</th>
                <th className="r">Amount</th>
                <th>Amount check</th>
                <th>Ledger</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map((r) => (
                <tr key={r.index}>
                  <td>
                    <div className="cell-title">{r.name}</div>
                    <div className="cell-sub">
                      <Hash v={r.address} n={5} />
                    </div>
                  </td>
                  <td className="r">
                    <Xlm v={r.amount} />
                  </td>
                  <td>{r.amountOk ? <Badge tone="green" icon="check">Matches</Badge> : <Badge tone="red" icon="x">Mismatch</Badge>}</td>
                  <td>
                    {r.ledger === 'missing' ? (
                      <Badge tone="red" icon="x">Not found</Badge>
                    ) : r.ledger === 'match' ? (
                      report.network === 'testnet' ? (
                        <Hash v={r.txHash} n={6} href={`https://stellar.expert/explorer/testnet/tx/${r.txHash}`} />
                      ) : (
                        <Badge tone="green" icon="check">Confirmed</Badge>
                      )
                    ) : (
                      <Badge tone="red" icon="x">Differs</Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="card-foot">
            <span className="small text-2">
              Check that the treasury address is the foundation's own. This report covers the payments in this batch, not everything the treasury ever sent.
            </span>
          </div>
        </div>
      </div>
    );

  return (
    <div className="page narrow">
      <div>
        <h1>Audit a batch</h1>
        <p className="sub">Paste the auditor key a foundation gave you. Amounts are decrypted and checked locally, in this browser.</p>
      </div>
      <div className="card">
        <div className="card-pad stack">
          <label className="field">
            <span>Auditor key</span>
            <textarea className="textarea" rows={3} placeholder="llvk1_…" value={viewKey} onChange={(e) => setViewKey(e.target.value)} spellCheck={false} autoFocus />
          </label>
          <label className="field">
            <span>Batch</span>
            <input className="input mono" placeholder="Filled in from the key" value={batchId} onChange={(e) => setBatchId(e.target.value)} />
            {manifest && manifest.batchId === batchId && (
              <small>
                <Icon name="check" size={12} /> {manifest.title} · {manifest.foundation.name} · {manifest.grantees.length} grantees
              </small>
            )}
          </label>
          <Err e={a.error} />
          <Button variant="primary" size="lg" block icon="shield" disabled={!viewKey.trim() || !batchId.trim() || a.busy} onClick={verify}>
            {a.busy ? 'Verifying…' : 'Verify batch'}
          </Button>
        </div>
        <div className="card-foot">
          <span className="small text-2">Try it on two real payments on Stellar testnet.</span>
          <Button
            size="sm"
            icon="globe"
            onClick={() => {
              setManifest(sample.manifest as Manifest);
              setBatchId(sample.manifest.batchId);
              setViewKey(sample.viewKey);
            }}
          >
            Load testnet example
          </Button>
        </div>
        <div className="card-foot">
          <span className="small muted">Have the public record as a file?</span>
          <label className="btn btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
            <Icon name="upload" size={14} /> Upload
            <input type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && loadFile(e.target.files[0])} />
          </label>
        </div>
      </div>
    </div>
  );
}
