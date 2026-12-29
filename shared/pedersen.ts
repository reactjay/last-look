// Pedersen commitments on Grumpkin, C = v·G + r·H: exactly the commitment that
// OpenZeppelin's stellar-confidential token puts on-chain for every transfer
// (`c_transfer`). Using the token's own curve and generators means an auditor
// checks the real payment, not a side record kept by this app.
//
//   base field (coordinates): BN254 F_r      scalar field: BN254 F_p
//   G, H: Barretenberg derive_generators("DEFAULT_DOMAIN_SEPARATOR") #0 and #1
//
// Commitments add up: C(a, r1) + C(b, r2) = C(a + b, r1 + r2 mod p).

import { weierstrass } from '@noble/curves/abstract/weierstrass.js';
import { Field } from '@noble/curves/abstract/modular.js';
import { fromHex, randomBytes, toHex } from './encoding.ts';

const FR = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;
export const ORDER = 0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47n;
const Fr = Field(FR);
const Point = weierstrass(
  {
    p: FR,
    n: ORDER,
    h: 1n,
    a: 0n,
    b: Fr.create(-17n),
    Gx: 0x083e7911d835097629f0067531fc15cafd79a89beecb39903f69572c636f4a5an,
    Gy: 0x1a7f5efaad7f315c25a918f30cc8d7333fccab7ad7c90f14de81bcc528f9935dn,
  },
  { Fp: Fr, Fn: Field(ORDER), allowInfinityPoint: true },
);
export type P = InstanceType<typeof Point>;

export const G: P = Point.BASE;
export const H: P = Point.fromAffine({
  x: 0x054aa86a73cb8a34525e5bbed6e43ba1198e860f5f3950268f71df4591bde402n,
  y: 0x209dcfbf2cfb57f9f6046f44d71ac6faf87254afc7407c04eb621a6287cac126n,
});

export function mod(a: bigint): bigint {
  const r = a % ORDER;
  return r >= 0n ? r : r + ORDER;
}

/** Uniform nonzero scalar below F_r (the smaller field), as the protocol requires for keys. */
export function randomScalar(): bigint {
  for (;;) {
    const b = randomBytes(32);
    b[0] &= 0x3f;
    const x = BigInt('0x' + toHex(b));
    if (x > 0n && x < FR) return x;
  }
}

export function mul(p: P, k: bigint): P {
  const s = mod(k);
  return s === 0n ? Point.ZERO : p.multiply(s);
}

export function commit(v: bigint, r: bigint): P {
  if (v < 0n) throw new Error('amount must be non-negative');
  return mul(G, v).add(mul(H, r));
}

/** On-chain layout: be(x) || be(y), 64 bytes; the identity is all zeros. */
export function pointHex(p: P): string {
  if (p.is0()) return '0'.repeat(128);
  const { x, y } = p.toAffine();
  return x.toString(16).padStart(64, '0') + y.toString(16).padStart(64, '0');
}

export function pointFromHex(h: string): P {
  const b = fromHex(h);
  if (b.length !== 64) throw new Error('commitment must be 64 bytes');
  if (b.every((x) => x === 0)) return Point.ZERO;
  const p = Point.fromAffine({ x: BigInt('0x' + toHex(b.slice(0, 32))), y: BigInt('0x' + toHex(b.slice(32))) });
  p.assertValidity();
  return p;
}

export const commitHex = (v: bigint, r: bigint): string => pointHex(commit(v, r));
export const sumPoints = (hexes: string[]): P => hexes.reduce<P>((acc, h) => acc.add(pointFromHex(h)), Point.ZERO);

export function verifyOpening(cHex: string, v: bigint, r: bigint): boolean {
  try {
    return pointFromHex(cHex).equals(commit(v, r));
  } catch {
    return false;
  }
}
