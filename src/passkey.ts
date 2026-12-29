// Passkeys for the console operator and for grantees.
//
// A grantee's passkey is bound to their claim on the first withdrawal. The server checks
// its signature on every later one, so a leaked claim link alone can't move what's left.
//
// The operator's passkey does two jobs:
//   1. A confirmation step in this browser before a batch is sent. The server doesn't
//      check it: this console has no logins and only listens on this computer.
//   2. Backup encryption: the WebAuthn PRF extension yields a stable 32-byte secret
//      per (credential, salt). We HKDF it into the AES key for the opening backup, so
//      the backup file is useless without the operator's device or synced passkey.

import type { PasskeyAssertion, PasskeyKey } from '../shared/claim.ts';
import { fromB64u, randomBytes, te, toB64u } from '../shared/encoding.ts';

const LS_KEY = 'lastlook.passkey';
const PRF_SALT = te.encode('last-look/opening-backup/prf-salt/v1');

export interface StoredPasskey {
  credentialId: string;
  label: string;
  createdAt: string;
  prf: boolean;
}

export const passkeySupported = () => typeof window !== 'undefined' && !!window.PublicKeyCredential;

export function storedPasskey(): StoredPasskey | null {
  const s = localStorage.getItem(LS_KEY);
  return s ? (JSON.parse(s) as StoredPasskey) : null;
}

export function forgetPasskey() {
  localStorage.removeItem(LS_KEY);
}

async function create(label: string) {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: randomBytes(32) as BufferSource,
      rp: { name: 'Last Look' },
      user: { id: randomBytes(16) as BufferSource, name: label, displayName: label },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('passkey creation cancelled');
  return cred;
}

export async function createPasskey(label: string): Promise<StoredPasskey> {
  const cred = await create(label);
  const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean } };
  const stored: StoredPasskey = {
    credentialId: toB64u(new Uint8Array(cred.rawId)),
    label,
    createdAt: new Date().toISOString(),
    prf: !!ext.prf?.enabled,
  };
  localStorage.setItem(LS_KEY, JSON.stringify(stored));
  return stored;
}

/** A new passkey for a grantee. Only its public key leaves the device. */
export async function createClaimPasskey(label: string): Promise<PasskeyKey> {
  const cred = await create(label);
  const pub = (cred.response as AuthenticatorAttestationResponse).getPublicKey();
  if (!pub) throw new Error('this passkey type is not supported');
  return { credentialId: toB64u(new Uint8Array(cred.rawId)), publicKey: toB64u(new Uint8Array(pub)) };
}

async function get(challenge: Uint8Array, credentialId?: string) {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: challenge as BufferSource,
      userVerification: 'required',
      allowCredentials: credentialId ? [{ type: 'public-key', id: fromB64u(credentialId) as BufferSource }] : [],
      extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('passkey verification cancelled');
  return cred;
}

/** Ask the operator to confirm. Returns the PRF output when the authenticator supports it. */
export async function confirmPasskey(credentialId?: string): Promise<{ prf?: Uint8Array }> {
  const ext = (await get(randomBytes(32), credentialId)).getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } };
  const first = ext.prf?.results?.first;
  return { prf: first ? new Uint8Array(first) : undefined };
}

/** Sign one specific challenge, for the server to check. */
export async function signChallenge(challenge: Uint8Array, credentialId: string): Promise<PasskeyAssertion> {
  const cred = await get(challenge, credentialId);
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    credentialId: toB64u(new Uint8Array(cred.rawId)),
    clientDataJSON: toB64u(new Uint8Array(r.clientDataJSON)),
    authenticatorData: toB64u(new Uint8Array(r.authenticatorData)),
    signature: toB64u(new Uint8Array(r.signature)),
  };
}

export const PRF_SALT_LABEL = 'last-look/opening-backup/prf-salt/v1';

const BACKUP_FLAG = 'lastlook.backupAt';
export const backupDone = () => !!localStorage.getItem(BACKUP_FLAG);
export const markBackupDone = () => localStorage.setItem(BACKUP_FLAG, new Date().toISOString());
