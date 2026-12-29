// Opening backup: an encrypted export of everything needed to keep spending.
//
// On a confidential token the chain stores commitments, not openings. Lose the
// opening (amount + blinding) of your balance and you can't build the next proof.
// A grantmaker can't run on "hope the laptop survives", so the console exports its
// opening state as one encrypted file, keyed by either:
//   - a passkey (WebAuthn PRF extension → HKDF → AES-256-GCM), or
//   - a passphrase (PBKDF2-SHA256, 600k iterations → AES-256-GCM).

import { hkdf32, open, passphraseKey, seal, type Sealed } from './aead.ts';
import { fromB64u, randomBytes, toB64u } from './encoding.ts';

export const BACKUP_VERSION = 'last-look/opening-backup/v1';

export interface BackupFile {
  version: typeof BACKUP_VERSION;
  createdAt: string;
  kdf:
    | { type: 'pbkdf2-sha256'; salt: string; iterations: number }
    | { type: 'webauthn-prf'; credentialId: string; prfSalt: string };
  sealed: Sealed;
}

const AAD = BACKUP_VERSION;

export async function encryptWithPassphrase(state: unknown, passphrase: string, iterations = 600_000): Promise<BackupFile> {
  if (passphrase.length < 10) throw new Error('use a passphrase of at least 10 characters');
  const salt = randomBytes(16);
  const key = await passphraseKey(passphrase, salt, iterations);
  return {
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    kdf: { type: 'pbkdf2-sha256', salt: toB64u(salt), iterations },
    sealed: await seal(key, JSON.stringify(state), AAD),
  };
}

export async function encryptWithPrf(state: unknown, prfOutput: Uint8Array, credentialId: string, prfSalt: string): Promise<BackupFile> {
  const key = await hkdf32(prfOutput, AAD);
  return {
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    kdf: { type: 'webauthn-prf', credentialId, prfSalt },
    sealed: await seal(key, JSON.stringify(state), AAD),
  };
}

export async function decryptBackup<T>(file: BackupFile, secret: { passphrase?: string; prfOutput?: Uint8Array }): Promise<T> {
  if (file.version !== BACKUP_VERSION) throw new Error(`unsupported backup version ${file.version}`);
  let key: Uint8Array;
  if (file.kdf.type === 'pbkdf2-sha256') {
    if (!secret.passphrase) throw new Error('this backup needs its passphrase');
    key = await passphraseKey(secret.passphrase, fromB64u(file.kdf.salt), file.kdf.iterations);
  } else {
    if (!secret.prfOutput) throw new Error('this backup needs the passkey that created it');
    key = await hkdf32(secret.prfOutput, AAD);
  }
  return JSON.parse(await open(key, file.sealed, AAD)) as T;
}
