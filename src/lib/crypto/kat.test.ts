// Known-answer tests of the post-quantum primitives under the sharing
// protocol (share.ts): ML-DSA-65 against NIST's ACVP vectors, also checked
// with a second implementation (node:crypto, which is OpenSSL's), and X-Wing
// against the test vectors of its draft. The vectors are in kat.json; its
// "about" says where each comes from.
import { createHash, createPrivateKey, createPublicKey, sign as nodeSign, verify as nodeVerifyRaw, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { describe, expect, it } from 'vitest';

interface KeyGenCase {
  tcId: number;
  seed: string;
  pkSha256: string;
  skSha256: string;
}

interface SigGenCase {
  tcId: number;
  deterministic: boolean;
  sk: string;
  message: string;
  context: string;
  /** Hedged cases only: FIPS 204's rnd. */
  rnd?: string;
  signatureSha256: string;
}

interface SigVerCase {
  tcId: number;
  testPassed: boolean;
  reason: string;
  pk: string;
  message: string;
  context: string;
  signature: string;
}

interface XWingCase {
  seed: string;
  pk: string;
  eseed: string;
  ct: string;
  ss: string;
}

interface KatFile {
  about: string[];
  mlDsa65: { keyGen: KeyGenCase[]; sigGen: SigGenCase[]; sigVer: SigVerCase[] };
  xWing: XWingCase[];
}

const kat = JSON.parse(readFileSync(fileURLToPath(new URL('./kat.json', import.meta.url)), 'utf8')) as KatFile;

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, 'hex'));
const hex = (value: Uint8Array): string => Buffer.from(value).toString('hex');
const sha256 = (value: Uint8Array): string => createHash('sha256').update(value).digest('hex');

// node:crypto's ML-DSA-65: a private key from its seed (PKCS #8, seed-only form), a public key from its bytes (SPKI).
const PKCS8_SEED_PREFIX = Buffer.from('3034020100300b060960864801650304031204228020', 'hex');
const SPKI_PREFIX = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');

function nodePrivate(seed: Uint8Array): KeyObject {
  return createPrivateKey({ key: Buffer.concat([PKCS8_SEED_PREFIX, seed]), format: 'der', type: 'pkcs8' });
}

function nodePublic(publicKey: Uint8Array): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, publicKey]), format: 'der', type: 'spki' });
}

function nodeVerify(publicKey: Uint8Array, message: Uint8Array, context: Uint8Array, signature: Uint8Array): boolean {
  try {
    return nodeVerifyRaw(null, message, { key: nodePublic(publicKey), context }, signature);
  } catch {
    return false;
  }
}

describe('ML-DSA-65 (FIPS 204), NIST ACVP vectors', () => {
  it('has the cases it is meant to have', () => {
    expect(kat.mlDsa65.keyGen).toHaveLength(25);
    expect(kat.mlDsa65.sigGen.map((c) => c.deterministic)).toEqual([true, true, true, true, false, false, false, false]);
    expect(kat.mlDsa65.sigGen.some((c) => c.context === '')).toBe(true);
    expect(new Set(kat.mlDsa65.sigVer.map((c) => c.reason)).size).toBe(5);
    expect(kat.mlDsa65.sigVer.filter((c) => c.testPassed)).toHaveLength(2);
  });

  it('keyGen: the key pair of each seed, in both implementations', () => {
    for (const c of kat.mlDsa65.keyGen) {
      const pair = ml_dsa65.keygen(bytes(c.seed));
      expect(pair.publicKey, `tcId ${c.tcId}`).toHaveLength(1952);
      expect(pair.secretKey, `tcId ${c.tcId}`).toHaveLength(4032);
      expect([sha256(pair.publicKey), sha256(pair.secretKey)], `tcId ${c.tcId}`).toEqual([c.pkSha256, c.skSha256]);
      const spki = createPublicKey(nodePrivate(bytes(c.seed))).export({ format: 'der', type: 'spki' });
      expect(sha256(spki.subarray(-1952)), `tcId ${c.tcId}`).toBe(c.pkSha256);
    }
  });

  it('sigGen: deterministic and hedged signatures with a context (the external, pure interface)', () => {
    for (const c of kat.mlDsa65.sigGen) {
      const signature = ml_dsa65.sign(bytes(c.message), bytes(c.sk), { context: bytes(c.context), extraEntropy: c.deterministic ? false : bytes(c.rnd!) });
      expect(signature, `tcId ${c.tcId}`).toHaveLength(3309);
      expect(sha256(signature), `tcId ${c.tcId}`).toBe(c.signatureSha256);
    }
  });

  it('sigVer: accepts the valid signatures and refuses the changed ones, in both implementations', () => {
    for (const c of kat.mlDsa65.sigVer) {
      const args = [bytes(c.pk), bytes(c.message), bytes(c.context), bytes(c.signature)] as const;
      expect(ml_dsa65.verify(args[3], args[1], args[0], { context: args[2] }), `tcId ${c.tcId}: ${c.reason}`).toBe(c.testPassed);
      expect(nodeVerify(...args), `tcId ${c.tcId}: ${c.reason}`).toBe(c.testPassed);
      if (c.testPassed) {
        // The same signature under another context is refused.
        expect(ml_dsa65.verify(args[3], args[1], args[0], { context: Uint8Array.of(...args[2], 1) }), `tcId ${c.tcId}`).toBe(false);
      }
    }
  });

  it('agrees with node:crypto both ways on fresh keys and messages', () => {
    const context = new TextEncoder().encode('cal/v1/share');
    for (let i = 0; i < 4; i++) {
      const seed = crypto.getRandomValues(new Uint8Array(32));
      const message = crypto.getRandomValues(new Uint8Array(1 + i * 700));
      const pair = ml_dsa65.keygen(seed);
      // Hedged, by each implementation; each checks the other's.
      const ours = ml_dsa65.sign(message, pair.secretKey, { context });
      expect(nodeVerify(pair.publicKey, message, context, ours)).toBe(true);
      const theirs = Uint8Array.from(nodeSign(null, message, { key: nodePrivate(seed), context }));
      expect(ml_dsa65.verify(theirs, message, pair.publicKey, { context })).toBe(true);
      // One bit changed anywhere: refused by both.
      const changed = Uint8Array.from(ours);
      changed[i * 800] ^= 1;
      expect(ml_dsa65.verify(changed, message, pair.publicKey, { context })).toBe(false);
      expect(nodeVerify(pair.publicKey, message, context, changed)).toBe(false);
    }
  });
});

describe('X-Wing (ML-KEM-768 + X25519), the draft\'s test vectors', () => {
  it('derives the key pair, encapsulates and decapsulates as the draft says', () => {
    expect(kat.xWing).toHaveLength(3);
    for (const [i, c] of kat.xWing.entries()) {
      const pair = ml_kem768_x25519.keygen(bytes(c.seed));
      expect(hex(pair.publicKey), `vector ${i}`).toBe(c.pk);
      const sealed = ml_kem768_x25519.encapsulate(bytes(c.pk), bytes(c.eseed));
      expect([hex(sealed.cipherText), hex(sealed.sharedSecret)], `vector ${i}`).toEqual([c.ct, c.ss]);
      expect(hex(ml_kem768_x25519.decapsulate(bytes(c.ct), bytes(c.seed))), `vector ${i}`).toBe(c.ss);
    }
  });
});
