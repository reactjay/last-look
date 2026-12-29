import { useCallback, useEffect, useState } from 'react';
import { api, IS_DEMO, type Status } from './api.ts';
import { Logo, useHashRoute } from './ui.tsx';
import { Overview } from './views/Overview.tsx';
import { NewBatch } from './views/NewBatch.tsx';
import { BatchDetail } from './views/BatchDetail.tsx';
import { Auditor } from './views/Auditor.tsx';
import { Claim } from './views/Claim.tsx';
import { Security } from './views/Security.tsx';
import { PublicLedger } from './views/PublicLedger.tsx';

const NAV: [string, string, string[]][] = [
  ['', 'Overview', ['', 'new', 'batch']],
  ['ledger', 'Public ledger', ['ledger']],
  ['audit', 'Audit', ['audit']],
  ['security', 'Security', ['security']],
];

export function App() {
  const route = useHashRoute();
  const [status, setStatus] = useState<Status | null>(null);
  const [offline, setOffline] = useState(false);
  const refresh = useCallback(
    () =>
      api.status().then(
        (s) => {
          setStatus(s);
          setOffline(false);
        },
        () => setOffline(true),
      ),
    [],
  );
  useEffect(() => {
    void refresh();
  }, [refresh, route.join('/')]);

  if (route[0] === 'claim') return <Claim id={route[1]} keyB64={route.slice(2).join('/')} />;

  const view = route[0] ?? '';
  return (
    <>
      <header className="topbar">
        <div className="topbar-in">
          <Logo />
          <nav className="tabs">
            {NAV.map(([path, label, match]) => (
              <a key={path} href={`#/${path}`} className={match.includes(view) ? 'on' : ''}>
                {label}
              </a>
            ))}
          </nav>
          <span className="pill">
            <span className={`dot ${status?.engine ?? ''}`} />
            {offline ? 'API offline' : status ? (status.engine === 'testnet' ? 'Stellar testnet' : IS_DEMO ? 'Demo · simulated' : 'Local simulation') : 'Connecting…'}
          </span>
        </div>
      </header>
      {IS_DEMO && view !== 'audit' && (
        <div className="demo-note">
          This demo runs on a simulated ledger in your browser. <a href="#/audit">Audit two real payments on Stellar testnet</a>
        </div>
      )}
      {view === '' && <Overview status={status} refresh={refresh} />}
      {view === 'new' && <NewBatch status={status} />}
      {view === 'batch' && <BatchDetail id={route[1]} />}
      {view === 'ledger' && <PublicLedger />}
      {view === 'audit' && <Auditor initialBatch={route[1]} />}
      {view === 'security' && <Security refresh={refresh} />}
    </>
  );
}
