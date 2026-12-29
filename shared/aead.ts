// Authenticated encryption via WebCrypto (available in browsers and Node ≥ 20).

import { fromB64u, randomBytes, td, te, toB64u } from './encoding.ts';

const subtle = () => globalThis.crypto.subtle;

export interface Sealed {
  alg: 'AES-256-GCM';
  iv: string; // base64url
  ct: string; // base64url
}

async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== 32) throw new Error('key must be 32 bytes');
  return subtle().importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(key: Uint8Array, plaintext: string, aad = ''): Promise<Sealed> {
  const iv = randomBytes(12);
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: te.encode(aad) as BufferSource },
    await aesKey(key),
    te.encode(plaintext) as BufferSource,
  );
  return { alg: 'AES-256-GCM', iv: toB64u(iv), ct: toB64u(new Uint8Array(ct)) };
}

export async function open(key: Uint8Array, sealed: Sealed, aad = ''): Promise<string> {
  try {
    const pt = await subtle().decrypt(
      { name: 'AES-GCM', iv: fromB64u(sealed.iv) as BufferSource, additionalData: te.encode(aad) as BufferSource },
      await aesKey(key),
      fromB64u(sealed.ct) as BufferSource,
    );
    return td.decode(pt);
  } catch {
    throw new Error('decryption failed: wrong key or tampered data');
  }
}

/** Derive a 32-byte key from a human passphrase. */
export async function passphraseKey(passphrase: string, salt: Uint8Array, iterations = 600_000): Promise<Uint8Array> {
  const base = await subtle().importKey('raw', te.encode(passphrase) as BufferSource, 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle().deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    base,
    256,
  );
  return new Uint8Array(bits);
}

/** HKDF-SHA256 to 32 bytes; used to turn a passkey PRF output into a backup key. */
export async function hkdf32(ikm: Uint8Array, info: string, salt = new Uint8Array(32)): Promise<Uint8Array> {
  const base = await subtle().importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits']);
  const bits = await subtle().deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: te.encode(info) as BufferSource },
    base,
    256,
  );
  return new Uint8Array(bits);
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await subtle().digest('SHA-256', te.encode(s) as BufferSource);
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
}
