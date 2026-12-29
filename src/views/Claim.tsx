import { useEffect, useState } from 'react';
import { api, IS_DEMO, type ClaimView } from '../api.ts';
import { openClaim, withdrawChallenge, type ClaimSecret, type PasskeyAssertion, type PasskeyKey } from '../../shared/claim.ts';
import { stroopsToXlm, xlmToStroops } from '../../shared/encoding.ts';
import { verifyOpening } from '../../shared/pedersen.ts';
import { addressOfSecret, isAddress, randomStellarKeypair } from '../../shared/strkey.ts';
import { Button, Copy, Err, Hash, Icon, Logo, useAsync, Xlm } from '../ui.tsx';
import { createClaimPasskey, passkeySupported, signChallenge } from '../passkey.ts';

function parse(s: string): bigint | null {
  try {
    const v = xlmToStroops(s.replace(/,/g, ''));
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

export function Claim({ id, keyB64 }: { id: string; keyB64: string }) {
  const [c, setC] = useState<ClaimView | null>(null);
  const [grant, setGrant] = useState<ClaimSecret | null>(null);
  const [mode, setMode] = useState<'choose' | 'existing' | 'new'>('choose');
  const [dest, setDest] = useState('');
  const [amt, setAmt] = useState('');
  const [wallet, setWallet] = useState<{ publicKey: string; secret: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [passkeyFailed, setPasskeyFailed] = useState(false);
  const load = useAsync();
  const act = useAsync();

  useEffect(() => {
    void load.run(async () => {
      const v = await api.claimView(id);
      // The amount is unlocked here, in the browser, with the key from the link.
      const s = await openClaim(id, v.sealed, keyB64);
      if (addressOfSecret(s.secret) !== v.address) throw new Error('claim does not match its account');
      setGrant(s);
      setC(v);
      setAmt(stroopsToXlm(BigInt(s.amount) - withdrawn(v)));
    });
  }, [id, keyB64]);

  const withdrawn = (v: ClaimView) => v.withdrawals.reduce((a, w) => a + BigInt(w.amount), 0n);
  const verified = !!c && !!grant && verifyOpening(c.commitment, BigInt(grant.amount), BigInt(grant.blinding));
  const left = c && grant ? BigInt(grant.amount) - withdrawn(c) : 0n;
  const amount = parse(amt);
  const amountOk = amount !== null && amount <= left;
  const destOk = isAddress(dest.trim());
  const last = c?.withdrawals.at(-1);

  const withdraw = (usePasskey: boolean) =>
    act.run(async () => {
      const body: { newPasskey?: PasskeyKey; assertion?: PasskeyAssertion } = {};
      const to = dest.trim();
      const value = amount!.toString();
      if (c!.passkeyId) {
        const { nonce } = await api.challenge(id);
        body.assertion = await signChallenge(await withdrawChallenge({ claimId: id, destination: to, amount: value, nonce }), c!.passkeyId);
      } else if (usePasskey) {
        try {
          body.newPasskey = await createClaimPasskey(`${c!.name} · grant`);
        } catch {
          setPasskeyFailed(true);
          throw new Error("The passkey wasn't created. Try again, or continue without one.");
        }
      }
      await api.redeem(id, { key: keyB64, destination: to, amount: value, ...body });
      const v = await api.claimView(id);
      setC(v);
      setAmt(stroopsToXlm(BigInt(grant!.amount) - withdrawn(v)));
      setMode('choose');
      setPasskeyFailed(false);
    });

  return (
    <div className="claim-bg">
      <div className="claim-col">
        <Logo />

        {load.error && (
          <div className="card card-pad stack-sm" style={{ textAlign: 'center' }}>
            <h2>This link doesn't work</h2>
            <p className="small text-2">It may be incomplete. Copy the whole link from your email and try again.{IS_DEMO && ' In this demo, claim links only work in the browser that sent the grant.'}</p>
          </div>
        )}
        {!grant && !load.error && <p className="muted" style={{ textAlign: 'center' }}>Opening your grant…</p>}

        {c && grant && (
          <>
            <div className="card">
              <div className="claim-hero">
                <span className="small muted">{c.foundation} sent you a grant</span>
                <div className="claim-amount">
                  <Xlm v={grant.amount} />
                </div>
                <span className="small text-2">
                  {c.batchTitle} · for {c.name}
                </span>
                {verified && (
                  <span className="badge badge-green" title="The amount opens the commitment of the payment you received">
                    <Icon name="shield" size={12} /> Amount matches the payment
                  </span>
                )}
              </div>
              <div className="privacy-row">
                <div>
                  <span className="k">
                    <Icon name="globe" size={11} /> Public
                  </span>
                  <span className="v">{c.foundation} paid you</span>
                </div>
                <div>
                  <span className="k">
                    <Icon name="lock" size={11} /> Private
                  </span>
                  <span className="v">How much</span>
                </div>
              </div>
            </div>

            {last && (
              <div className="card card-pad stack-sm" style={{ alignItems: 'center', textAlign: 'center' }}>
                <span className="empty-icon" style={{ background: 'var(--green-soft)', color: 'var(--green)' }}>
                  <Icon name="check" size={22} />
                </span>
                <h2>
                  <Xlm v={last.amount} /> sent to your wallet
                </h2>
                <p className="small text-2">
                  <Hash v={last.destination} n={6} />
                  {c.network === 'testnet' && (
                    <>
                      {' · '}
                      <a href={`https://stellar.expert/explorer/testnet/tx/${last.txHash}`} target="_blank" rel="noreferrer">
                        View transaction
                      </a>
                    </>
                  )}
                </p>
              </div>
            )}

            {!c.done && (
              <div className="card">
                <div className="card-pad stack">
                  <h2>{last ? 'Withdraw more' : 'Where should we send it?'}</h2>
                  {last && (
                    <p className="small text-2">
                      <Xlm v={left} /> still private in your grant account. Come back to this link any time.
                    </p>
                  )}

                  {mode === 'choose' && (
                    <div className="stack-sm">
                      <Button size="lg" block icon="wallet" onClick={() => setMode('existing')}>
                        I have a Stellar wallet
                      </Button>
                      <Button
                        size="lg"
                        block
                        icon="plus"
                        onClick={() => {
                          const kp = randomStellarKeypair();
                          setWallet(kp);
                          setDest(kp.publicKey);
                          setSaved(false);
                          setMode('new');
                        }}
                      >
                        Create a wallet for me
                      </Button>
                    </div>
                  )}

                  {mode === 'existing' && (
                    <label className="field">
                      <span>Your Stellar address</span>
                      <input className="input mono" placeholder="G…" value={dest} onChange={(e) => setDest(e.target.value)} autoFocus />
                      {dest && !destOk && <small className="err">That doesn't look like a Stellar address. It starts with G and is 56 characters long.</small>}
                    </label>
                  )}

                  {mode === 'new' && wallet && (
                    <div className="stack-sm">
                      <div className="callout callout-amber">
                        <Icon name="key" />
                        <div className="grow small">
                          <strong>Save your secret key now.</strong> It's the only way into your new wallet, and we can't recover it.
                        </div>
                      </div>
                      <div className="keybox">{wallet.secret}</div>
                      <div className="spread">
                        <label className="row small" style={{ cursor: 'pointer' }}>
                          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I've saved it somewhere safe
                        </label>
                        <Copy text={wallet.secret} />
                      </div>
                    </div>
                  )}

                  {mode !== 'choose' && (
                    <>
                      <label className="field">
                        <span>How much to withdraw now</span>
                        <div className="input-affix">
                          <input className="input" value={amt} onChange={(e) => setAmt(e.target.value)} inputMode="decimal" />
                          <span className="affix">XLM</span>
                        </div>
                        {!amountOk && <small className="err">Enter an amount up to {stroopsToXlm(left)} XLM.</small>}
                      </label>
                      <div className="callout callout-amber">
                        <Icon name="globe" />
                        <div className="grow small">
                          {amount !== null && amount === BigInt(grant.amount)
                            ? 'Withdrawals are public. Taking the full amount at once shows everyone the size of your grant. Withdraw part of it to keep the total private.'
                            : amount !== null && amount === left
                              ? 'Withdrawals are public. Taking the rest lets anyone add up the size of your grant.'
                              : 'This withdrawal will be public. What stays in your grant account remains hidden.'}
                        </div>
                      </div>
                      <Err e={act.error} />
                      <Button
                        variant="primary"
                        size="lg"
                        block
                        icon={passkeySupported() ? 'fingerprint' : 'arrowRight'}
                        disabled={act.busy || !destOk || !amountOk || (mode === 'new' && !saved)}
                        onClick={() => withdraw(passkeySupported())}
                      >
                        {act.busy ? 'Sending…' : 'Withdraw'}
                      </Button>
                      {passkeyFailed && !c.passkeyId && (
                        <Button size="sm" disabled={act.busy || !destOk || !amountOk || (mode === 'new' && !saved)} onClick={() => withdraw(false)}>
                          Continue without a passkey
                        </Button>
                      )}
                      <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'center' }} onClick={() => { setMode('choose'); setDest(''); setSaved(false); act.setError(null); }}>
                        Back
                      </button>
                    </>
                  )}
                </div>
                <div className="card-foot">
                  <span className="small muted">
                    {c.passkeyId ? 'Your passkey approves every withdrawal.' : 'Your passkey will protect whatever stays in the account.'}
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
