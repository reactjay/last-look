// Verifies a WebAuthn assertion (ES256 or RS256) against a stored public key.
// WebCrypto only, so the in-browser demo runs the same check as the server.
import { fromB64u, te, toB64u, toHex } from '../shared/encoding.ts';
import type { PasskeyAssertion, PasskeyKey } from '../shared/claim.ts';

const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));

/** ASN.1 DER ECDSA signature → the r||s form WebCrypto expects. */
function rawSignature(der: Uint8Array): Uint8Array {
  const out = new Uint8Array(64);
  let at = 2;
  for (const end of [32, 64]) {
    const len = der[at + 1];
    let int = der.slice(at + 2, at + 2 + len);
    while (int.length > 32 && int[0] === 0) int = int.slice(1);
    if (der[at] !== 2 || int.length > 32) throw new Error('malformed signature');
    out.set(int, end - int.length);
    at += 2 + len;
  }
  return out;
}

async function verifies(spki: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean> {
  const load = (alg: EcKeyImportParams | RsaHashedImportParams) => crypto.subtle.importKey('spki', spki as BufferSource, alg, false, ['verify']);
  const ec = await load({ name: 'ECDSA', namedCurve: 'P-256' }).catch(() => null);
  if (ec) return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, ec, rawSignature(signature) as BufferSource, data as BufferSource);
  const rsa = await load({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' });
  return crypto.subtle.verify('RSASSA-PKCS1-v1_5', rsa, signature as BufferSource, data as BufferSource);
}

export async function verifyAssertion(a: PasskeyAssertion, key: PasskeyKey, challenge: Uint8Array, origin: string): Promise<void> {
  const fail = (why: string): never => {
    throw new Error(`Passkey check failed: ${why}.`);
  };
  if (a.credentialId !== key.credentialId) fail('this is a different passkey');
  const clientData = fromB64u(a.clientDataJSON);
  const authData = fromB64u(a.authenticatorData);
  const cd = JSON.parse(new TextDecoder().decode(clientData)) as { type: string; challenge: string; origin: string };
  if (cd.type !== 'webauthn.get') fail('wrong type');
  if (cd.challenge !== toB64u(challenge)) fail('it approved something else');
  if (cd.origin !== origin) fail('wrong site');
  const rpHash = await sha256(te.encode(new URL(origin).hostname));
  if (authData.length < 37 || toHex(rpHash) !== toHex(authData.slice(0, 32))) fail('wrong site');
  if ((authData[32] & 0x05) !== 0x05) fail('user was not verified'); // UP | UV
  const signed = new Uint8Array([...authData, ...(await sha256(clientData))]);
  if (!(await verifies(fromB64u(key.publicKey), fromB64u(a.signature), signed).catch(() => false))) fail('bad signature');
}
