// Shared by the claim page and the server: how a claim is sealed, and exactly what a
// passkey signs when it approves a withdrawal.
import { open, type Sealed } from './aead.ts';
import { fromB64u, te } from './encoding.ts';

export const claimAad = (claimId: string) => `last-look/claim/v1|${claimId}`;

export interface ClaimSecret {
  secret: string; // claim account seed
  amount: string; // stroops
  blinding: string;
}

export async function openClaim(claimId: string, sealed: Sealed, keyB64u: string): Promise<ClaimSecret> {
  return JSON.parse(await open(fromB64u(keyB64u), sealed, claimAad(claimId))) as ClaimSecret;
}

/** WebAuthn challenge that ties an approval to one withdrawal. `nonce` is single-use. */
export async function withdrawChallenge(w: { claimId: string; destination: string; amount: string; nonce: string }): Promise<Uint8Array> {
  const text = `last-look/withdraw/v1|${w.claimId}|${w.destination}|${w.amount}|${w.nonce}`;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(text) as BufferSource));
}

export interface PasskeyKey {
  credentialId: string;
  publicKey: string; // SPKI DER, b64url
}

export interface PasskeyAssertion {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}
