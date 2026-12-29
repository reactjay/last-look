import { useState } from 'react';
import { api, type Status } from '../api.ts';
import { xlmToStroops } from '../../shared/encoding.ts';
import { Badge, Button, Err, go, Icon, Modal, Sealed, Stepper, useAsync, Xlm } from '../ui.tsx';
import { confirmPasskey, storedPasskey } from '../passkey.ts';

interface Row {
  id: number;
  name: string;
  amount: string;
}

let nextId = 1;
const row = (name = '', amount = ''): Row => ({ id: nextId++, name, amount });

const SAMPLE: Row[] = [
  row('River Valley Free Clinic', '1250'),
  row('Open Maps Cooperative', '480'),
  row('Eastside Youth Robotics', '225.50'),
  row('Literacy Now Collective', '700'),
];

function parseAmount(s: string): bigint | null {
  try {
    const v = xlmToStroops(s.replace(/,/g, ''));
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

export function NewBatch({ status }: { status: Status | null }) {
  const [step, setStep] = useState(0);
  const [title, setTitle] = useState('Spring 2027 community grants');
  const [rows, setRows] = useState<Row[]>(SAMPLE);
  const [pasting, setPasting] = useState(false);
  const a = useAsync();

  const t = status?.treasury;
  if (status && !t) {
    go('/');
    return null;
  }
  const available = t ? BigInt(t.spendable) + BigInt(t.receiving) : 0n;
  const filled = rows.filter((r) => r.name.trim() || r.amount.trim());
  const invalid = filled.filter((r) => !r.name.trim() || parseAmount(r.amount) === null);
  const total = filled.reduce((s, r) => s + (parseAmount(r.amount) ?? 0n), 0n);
  const over = total > available;
  const canContinue = filled.length > 0 && invalid.length === 0 && !over && title.trim();

  const update = (id: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const submit = () =>
    a.run(async () => {
      const pk = storedPasskey();
      if (pk) await confirmPasskey(pk.credentialId);
      const b = await api.createBatch(
        title.trim(),
        filled.map((r) => ({ name: r.name.trim(), amount: parseAmount(r.amount)!.toString() })),
      );
      go(`/batch/${b.batchId}`);
    });

  return (
    <div className="page" style={{ maxWidth: 880 }}>
      <div>
        <div className="crumb">
          <a href="#/">Overview</a> / New batch
        </div>
        <div className="page-head">
          <h1>New batch</h1>
          <Stepper steps={['Grantees', 'Review & send']} at={step} />
        </div>
      </div>

      {step === 0 && (
        <>
          <div className="card card-pad">
            <label className="field">
              <span>Batch name</span>
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
              <small>Public. It appears in the batch record grantees and auditors see.</small>
            </label>
          </div>

          <div className="card">
            <div className="card-head">
              <div>
                <h2>Grantees</h2>
                <p>{filled.length} grantees · names are public, amounts are private</p>
              </div>
              <div className="row">
                <Button size="sm" icon="upload" onClick={() => setPasting(true)}>
                  Paste from spreadsheet
                </Button>
              </div>
            </div>
            <table className="table edit">
              <thead>
                <tr>
                  <th style={{ width: '60%' }}>Grantee name</th>
                  <th>Amount</th>
                  <th style={{ width: 48 }} />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const bad = (r.name.trim() || r.amount.trim()) && parseAmount(r.amount) === null;
                  return (
                    <tr key={r.id}>
                      <td>
                        <input className="input bare" placeholder="Organization or person" value={r.name} onChange={(e) => update(r.id, { name: e.target.value })} />
                      </td>
                      <td>
                        <div className="input-affix">
                          <input
                            className="input bare num"
                            placeholder="0.00"
                            inputMode="decimal"
                            value={r.amount}
                            style={bad ? { borderColor: 'var(--red)' } : undefined}
                            onChange={(e) => update(r.id, { amount: e.target.value })}
                          />
                          <span className="affix">XLM</span>
                        </div>
                      </td>
                      <td>
                        <button className="icon-btn" aria-label="Remove" onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}>
                          <Icon name="trash" size={15} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div style={{ padding: '8px 14px' }}>
              <Button variant="ghost" size="sm" icon="plus" onClick={() => setRows((rs) => [...rs, row()])}>
                Add grantee
              </Button>
            </div>
            <div className="card-foot">
              <div>
                <div className="small muted">Total</div>
                <div style={{ fontWeight: 650, fontSize: 18 }}>
                  <Xlm v={total} />
                </div>
              </div>
              <div className="r">
                <div className="small muted">Available</div>
                <div style={{ fontWeight: 550, color: over ? 'var(--red)' : undefined }}>
                  <Xlm v={available} />
                </div>
              </div>
            </div>
          </div>

          {over && (
            <div className="callout callout-amber">
              <Icon name="wallet" />
              <div className="grow">The batch is larger than your confidential balance. Add funds from the Overview page first.</div>
              <Button size="sm" onClick={() => go('/')}>
                Go to Overview
              </Button>
            </div>
          )}
          {invalid.length > 0 && <p className="err">Check {invalid.length === 1 ? 'one row' : `${invalid.length} rows`}: every grantee needs a name and a positive amount (up to 7 decimals).</p>}

          <div className="spread">
            <Button variant="ghost" onClick={() => go('/')}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!canContinue} onClick={() => setStep(1)}>
              Review <Icon name="arrowRight" size={14} />
            </Button>
          </div>
        </>
      )}

      {step === 1 && (
        <>
          <div className="grid2">
            <div className="card">
              <div className="card-head">
                <div>
                  <h2 className="row" style={{ gap: 6 }}>
                    <Icon name="globe" size={15} /> What the public sees
                  </h2>
                  <p>On-chain, and in the published batch record</p>
                </div>
              </div>
              <table className="table">
                <tbody>
                  {filled.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td className="r">
                        <Sealed />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card">
              <div className="card-head">
                <div>
                  <h2 className="row" style={{ gap: 6 }}>
                    <Icon name="eye" size={15} /> What you and your auditor see
                  </h2>
                  <p>Each grantee also sees their own amount</p>
                </div>
              </div>
              <table className="table">
                <tbody>
                  {filled.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td className="r">
                        <Xlm v={parseAmount(r.amount)!} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="card-foot">
                <span className="text-2">Total</span>
                <strong>
                  <Xlm v={total} />
                </strong>
              </div>
            </div>
          </div>

          <div className="card card-pad stack-sm">
            <h3>What happens next</h3>
            <ol className="small text-2" style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <li>Each grantee gets a claim account, and a confidential transfer goes to it.</li>
              <li>You get a private claim link for each grantee, to send by email or however you like.</li>
              <li>You get an auditor key that unlocks the amounts in this batch for your auditor.</li>
            </ol>
            {status?.engine === 'testnet' && <p className="small muted">On testnet, each payment needs two zero-knowledge proofs and two transactions. Allow about 20 seconds per grantee.</p>}
          </div>

          <Err e={a.error} />
          <div className="spread">
            <Button variant="ghost" icon="arrowLeft" onClick={() => setStep(0)}>
              Back
            </Button>
            <Button variant="primary" size="lg" icon={storedPasskey() ? 'fingerprint' : 'send'} disabled={a.busy} onClick={submit}>
              {a.busy ? 'Sending…' : `Send ${filled.length} payments`}
            </Button>
          </div>
        </>
      )}

      {pasting && <PasteModal onClose={() => setPasting(false)} onImport={(rs) => setRows(rs)} />}
    </div>
  );
}

function PasteModal({ onClose, onImport }: { onClose: () => void; onImport: (rows: Row[]) => void }) {
  const [text, setText] = useState('');
  const parsed = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const parts = l.split(/\t|,(?=[^,]*$)/);
      return row((parts[0] ?? '').trim(), (parts[1] ?? '').trim());
    });
  return (
    <Modal
      title="Paste grantees"
      sub="Copy two columns from Excel or Google Sheets: name, then amount."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={parsed.length === 0}
            onClick={() => {
              onImport(parsed);
              onClose();
            }}
          >
            Import {parsed.length || ''} rows
          </Button>
        </>
      }
    >
      <textarea className="textarea" rows={8} autoFocus placeholder={'River Valley Free Clinic\t1250\nOpen Maps Cooperative\t480'} value={text} onChange={(e) => setText(e.target.value)} />
      {parsed.length > 0 && (
        <Badge tone="brand">
          {parsed.length} rows detected · replaces the current list
        </Badge>
      )}
    </Modal>
  );
}
