import { useState } from 'react';
import { api } from '../api.ts';
import { decryptBackup, encryptWithPassphrase, encryptWithPrf, type BackupFile } from '../../shared/backup.ts';
import { Badge, Button, download, Err, Icon, Modal, useAsync } from '../ui.tsx';
import { backupDone, confirmPasskey, createPasskey, forgetPasskey, markBackupDone, passkeySupported, PRF_SALT_LABEL, storedPasskey } from '../passkey.ts';

export function Security({ refresh }: { refresh: () => void }) {
  const [pk, setPk] = useState(storedPasskey());
  const [backedUp, setBackedUp] = useState(backupDone());
  const [modal, setModal] = useState<'passphrase' | 'restore' | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const a = useAsync();
  const stamp = () => new Date().toISOString().slice(0, 10);

  const exportPasskey = () =>
    a.run(async () => {
      const { prf } = await confirmPasskey(pk!.credentialId);
      if (!prf) throw new Error("Your passkey can't encrypt files on this device. Use a passphrase instead.");
      download(`last-look-backup-${stamp()}.json`, await encryptWithPrf(await api.backupState(), prf, pk!.credentialId, PRF_SALT_LABEL));
      markBackupDone();
      setBackedUp(true);
      setMsg('Backup downloaded. Only your passkey can open it.');
    });

  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <div>
        <h1>Security</h1>
        <p className="sub">Confirm payments with a passkey, and keep a backup so a lost laptop doesn't mean lost funds.</p>
      </div>

      <div className="card">
        <div className="card-pad spread" style={{ alignItems: 'flex-start' }}>
          <div className="row" style={{ alignItems: 'flex-start', gap: 14, flexWrap: 'nowrap' }}>
            <span className="empty-icon" style={{ flex: 'none' }}>
              <Icon name="fingerprint" size={20} />
            </span>
            <div className="stack-sm" style={{ gap: 4 }}>
              <h2>Passkey</h2>
              <p className="small text-2">
                {pk
                  ? `This browser asks for "${pk.label}" before it sends a batch.`
                  : 'Use Touch ID, Face ID, Windows Hello or a security key to confirm each batch before it goes out.'}
              </p>
            </div>
          </div>
          {pk ? (
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <Badge tone="green" icon="check">On</Badge>
              <Button size="sm" variant="ghost" onClick={() => { forgetPasskey(); setPk(null); }}>
                Remove
              </Button>
            </div>
          ) : (
            <Button variant="primary" disabled={!passkeySupported() || a.busy} onClick={() => a.run(async () => setPk(await createPasskey('Foundation treasurer')))}>
              Add passkey
            </Button>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-pad stack">
          <div className="row" style={{ alignItems: 'flex-start', gap: 14, flexWrap: 'nowrap' }}>
            <span className="empty-icon" style={{ flex: 'none' }}>
              <Icon name="shield" size={20} />
            </span>
            <div className="stack-sm" style={{ gap: 4, flex: 1 }}>
              <div className="spread">
                <h2>Encrypted backup</h2>
                {backedUp ? <Badge tone="green" icon="check">Backed up</Badge> : <Badge tone="amber">Not backed up</Badge>}
              </div>
              <p className="small text-2">
                The blockchain hides your balance, so it can't restore it for you. This backup holds what you need to keep spending (your
                treasury key, balance secrets, and grantee claim links), encrypted.
              </p>
            </div>
          </div>
        </div>
        <div className="card-foot">
          <Button variant="ghost" size="sm" icon="upload" onClick={() => setModal('restore')}>
            Restore
          </Button>
          <div className="row">
            <Button size="sm" onClick={() => setModal('passphrase')}>
              Use passphrase
            </Button>
            <Button size="sm" variant="primary" icon="download" disabled={!pk || a.busy} onClick={exportPasskey} title={pk ? '' : 'Add a passkey first'}>
              Back up with passkey
            </Button>
          </div>
        </div>
      </div>

      <Err e={a.error} />
      {msg && <p className="success">{msg}</p>}

      {modal === 'passphrase' && (
        <PassphraseModal
          onClose={() => setModal(null)}
          onDone={() => {
            markBackupDone();
            setBackedUp(true);
            setMsg('Backup downloaded. Keep the passphrase somewhere separate, like your board secretary\'s password manager.');
          }}
        />
      )}
      {modal === 'restore' && (
        <RestoreModal
          onClose={() => setModal(null)}
          onDone={() => {
            refresh();
            setMsg('Restored. Your treasury, batches and claim links are back.');
          }}
        />
      )}
    </div>
  );
}

function PassphraseModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const a = useAsync();
  const ok = p1.length >= 10 && p1 === p2;
  return (
    <Modal
      title="Back up with a passphrase"
      sub="Choose a long passphrase. You'll need it to restore."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon="download"
            disabled={!ok || a.busy}
            onClick={() =>
              a.run(async () => {
                download(`last-look-backup-${new Date().toISOString().slice(0, 10)}.json`, await encryptWithPassphrase(await api.backupState(), p1));
                onDone();
                onClose();
              })
            }
          >
            {a.busy ? 'Encrypting…' : 'Download backup'}
          </Button>
        </>
      }
    >
      <label className="field">
        <span>Passphrase</span>
        <input className="input" type="password" value={p1} onChange={(e) => setP1(e.target.value)} autoFocus />
        <small>At least 10 characters. A few random words work well.</small>
      </label>
      <label className="field">
        <span>Confirm passphrase</span>
        <input className="input" type="password" value={p2} onChange={(e) => setP2(e.target.value)} />
        {p2 && p1 !== p2 && <small className="err">Passphrases don't match</small>}
      </label>
      <Err e={a.error} />
    </Modal>
  );
}

function RestoreModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<BackupFile | null>(null);
  const [pass, setPass] = useState('');
  const a = useAsync();
  return (
    <Modal
      title="Restore from backup"
      sub="This replaces everything currently in this console."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!file || a.busy || (file.kdf.type === 'pbkdf2-sha256' && !pass)}
            onClick={() =>
              a.run(async () => {
                let state: unknown;
                if (file!.kdf.type === 'webauthn-prf') {
                  const { prf } = await confirmPasskey(file!.kdf.credentialId);
                  if (!prf) throw new Error('Your passkey could not unlock this backup on this device.');
                  state = await decryptBackup(file!, { prfOutput: prf });
                } else {
                  state = await decryptBackup(file!, { passphrase: pass });
                }
                await api.restore(state);
                onDone();
                onClose();
              })
            }
          >
            {a.busy ? 'Restoring…' : 'Restore'}
          </Button>
        </>
      }
    >
      <label className="field">
        <span>Backup file</span>
        <input type="file" accept="application/json" onChange={async (e) => { const f = e.target.files?.[0]; a.setError(null); setFile(null); if (f) await a.run(async () => { const j = JSON.parse(await f.text().then((t) => t || '{}')) as BackupFile; if (!j.kdf) throw new Error('That is not a Last Look backup file.'); setFile(j); }); }} />
        {file && <small>{file.kdf.type === 'webauthn-prf' ? 'Locked with a passkey' : 'Locked with a passphrase'} · made {new Date(file.createdAt).toLocaleDateString()}</small>}
      </label>
      {file?.kdf.type === 'pbkdf2-sha256' && (
        <label className="field">
          <span>Passphrase</span>
          <input className="input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} />
        </label>
      )}
      <Err e={a.error} />
    </Modal>
  );
}
