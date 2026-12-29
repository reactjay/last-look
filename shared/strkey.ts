// Minimal Stellar StrKey, so the grantee and auditor pages don't load the full
// Stellar SDK just to handle addresses. G… = ed25519 public key, S… = seed.
import { ed25519 } from '@noble/curves/ed25519.js';
import { fromHex, randomBytes, te } from './encoding.ts';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const VERSION_G = 6 << 3;
const VERSION_S = 18 << 3;

function crc16xmodem(data: Uint8Array): number {
  let crc = 0;
  for (const b of data) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

function base32(data: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of data) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function encode(version: number, payload: Uint8Array): string {
  const body = new Uint8Array(35);
  body[0] = version;
  body.set(payload, 1);
  const crc = crc16xmodem(body.slice(0, 33));
  body[33] = crc & 0xff;
  body[34] = crc >> 8;
  return base32(body);
}

function decode(version: number, s: string): Uint8Array {
  if (!/^[A-Z2-7]{56}$/.test(s)) throw new Error('not a Stellar key');
  const out = new Uint8Array(35);
  let bits = 0;
  let value = 0;
  let n = 0;
  for (const c of s) {
    value = ((value << 5) | B32.indexOf(c)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out[n++] = (value >>> (bits - 8)) & 0xff;
      bits -= 8;
    }
  }
  const crc = crc16xmodem(out.slice(0, 33));
  if (out[0] !== version || out[33] !== (crc & 0xff) || out[34] !== crc >> 8) throw new Error('not a valid Stellar key');
  return out.slice(1, 33);
}

export function isAddress(s: string): boolean {
  try {
    decode(VERSION_G, s);
    return true;
  } catch {
    return false;
  }
}

export const addressOfSecret = (secret: string): string => encode(VERSION_G, ed25519.getPublicKey(decode(VERSION_S, secret)));

export function randomStellarKeypair(): { publicKey: string; secret: string } {
  const seed = randomBytes(32);
  return { publicKey: encode(VERSION_G, ed25519.getPublicKey(seed)), secret: encode(VERSION_S, seed) };
}

export const signText = (secret: string, text: string): Uint8Array => ed25519.sign(te.encode(text), decode(VERSION_S, secret));

export function verifyText(address: string, text: string, signatureHex: string): boolean {
  try {
    return ed25519.verify(fromHex(signatureHex), te.encode(text), decode(VERSION_G, address));
  } catch {
    return false;
  }
}
