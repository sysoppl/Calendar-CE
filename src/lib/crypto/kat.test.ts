// Known-answer tests of the post-quantum primitives under the sharing
// protocol (share.ts): ML-DSA-65 against NIST's ACVP vectors, also checked
// with a second implementation (node:crypto, which is OpenSSL's), and X-Wing
// against the test vectors of its draft and against a second implementation
// put together here from node:crypto's ML-KEM-768, X25519, SHA3-256 and
// SHAKE256. The vectors are in kat.json; its "about" says where each comes from.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  decapsulate as nodeDecapsulate,
  diffieHellman,
  encapsulate as nodeEncapsulate,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerifyRaw,
  type KeyObject,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { describe, expect, it } from 'vitest';
import { KIND, openJson } from './envelope';
import { importAccountKeys } from './keys';
import { deriveIdentity, makeCard, makeGrant, openGrant, readCard } from './share';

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

// A second X-Wing (draft-connolly-cfrg-xwing-kem), from node:crypto's parts:
// OpenSSL's ML-KEM-768 (FIPS 203) and X25519, SHA3-256 and SHAKE256.
//   keys        expanded = SHAKE256(seed, 96 bytes); ML-KEM-768 from d = expanded[0..32] and
//               z = expanded[32..64]; the X25519 secret is expanded[64..96]; pk = pk_M ‖ pk_X
//   ciphertext  ct = ct_M ‖ ct_X (1088 + 32 bytes)
//   secret      ss = SHA3-256(ss_M ‖ ss_X ‖ ct_X ‖ pk_X ‖ 5c2e2f2f5e5c)
const ML_KEM_PKCS8_SEED_PREFIX = Buffer.from('3054020100300b060960864801650304040204428040', 'hex');
const ML_KEM_SPKI_PREFIX = Buffer.from('308204b2300b0609608648016503040402038204a100', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const XWING_LABEL = Buffer.from('5c2e2f2f5e5c', 'hex');
const ML_KEM_PUBLIC = 1184;
const ML_KEM_CIPHERTEXT = 1088;

const x25519Public = (raw: Uint8Array): KeyObject => createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
const rawPublic = (key: KeyObject, length: number): Buffer => key.export({ format: 'der', type: 'spki' }).subarray(-length);

function refXWingKeys(seed: Uint8Array): { mlKem: KeyObject; x25519: KeyObject; pkX: Buffer; pk: Buffer } {
  const expanded = createHash('shake256', { outputLength: 96 }).update(seed).digest();
  const mlKem = createPrivateKey({ key: Buffer.concat([ML_KEM_PKCS8_SEED_PREFIX, expanded.subarray(0, 64)]), format: 'der', type: 'pkcs8' });
  const x25519 = createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, expanded.subarray(64, 96)]), format: 'der', type: 'pkcs8' });
  const pkX = rawPublic(createPublicKey(x25519), 32);
  return { mlKem, x25519, pkX, pk: Buffer.concat([rawPublic(createPublicKey(mlKem), ML_KEM_PUBLIC), pkX]) };
}

function refCombine(ssM: Uint8Array, ssX: Uint8Array, ctX: Uint8Array, pkX: Uint8Array): Buffer {
  return createHash('sha3-256').update(ssM).update(ssX).update(ctX).update(pkX).update(XWING_LABEL).digest();
}

function refDecapsulate(ct: Uint8Array, seed: Uint8Array): Buffer {
  const keys = refXWingKeys(seed);
  const ctX = ct.subarray(ML_KEM_CIPHERTEXT);
  const ssM = nodeDecapsulate(keys.mlKem, ct.subarray(0, ML_KEM_CIPHERTEXT));
  const ssX = diffieHellman({ privateKey: keys.x25519, publicKey: x25519Public(ctX) });
  return refCombine(ssM, ssX, ctX, keys.pkX);
}

function refEncapsulate(pk: Uint8Array): { ct: Buffer; ss: Buffer } {
  const pkX = pk.subarray(ML_KEM_PUBLIC);
  const mlKemPublic = createPublicKey({ key: Buffer.concat([ML_KEM_SPKI_PREFIX, pk.subarray(0, ML_KEM_PUBLIC)]), format: 'der', type: 'spki' });
  const { ciphertext, sharedKey } = nodeEncapsulate(mlKemPublic);
  const ephemeral = generateKeyPairSync('x25519');
  const ctX = rawPublic(ephemeral.publicKey, 32);
  const ssX = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: x25519Public(pkX) });
  return { ct: Buffer.concat([ciphertext, ctX]), ss: refCombine(sharedKey, ssX, ctX, pkX) };
}

describe("X-Wing against a second implementation (node:crypto: OpenSSL's ML-KEM-768 and X25519, SHA3-256)", () => {
  it("gives the draft's vectors as well", () => {
    for (const [i, c] of kat.xWing.entries()) {
      expect(hex(refXWingKeys(bytes(c.seed)).pk), `vector ${i}`).toBe(c.pk);
      expect(hex(refDecapsulate(bytes(c.ct), bytes(c.seed))), `vector ${i}`).toBe(c.ss);
    }
  });

  it('agrees both ways on fresh keys: the same public key, and each opens what the other sealed', () => {
    for (let i = 0; i < 4; i++) {
      const seed = crypto.getRandomValues(new Uint8Array(32));
      const ref = refXWingKeys(seed);
      const pair = ml_kem768_x25519.keygen(seed);
      expect(hex(pair.publicKey)).toBe(hex(ref.pk));
      const ours = ml_kem768_x25519.encapsulate(pair.publicKey);
      expect(ours.cipherText).toHaveLength(ML_KEM_CIPHERTEXT + 32);
      expect(hex(refDecapsulate(ours.cipherText, seed))).toBe(hex(ours.sharedSecret));
      const theirs = refEncapsulate(ref.pk);
      expect(hex(ml_kem768_x25519.decapsulate(theirs.ct, seed))).toBe(hex(theirs.ss));
    }
  });

  it("agrees on a changed ciphertext: ML-KEM's implicit rejection, or another X25519 half, gives the same other secret in both", () => {
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const pair = ml_kem768_x25519.keygen(seed);
    const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(pair.publicKey);
    for (const at of [0, 500, ML_KEM_CIPHERTEXT - 1, ML_KEM_CIPHERTEXT + 5]) {
      const changed = Uint8Array.from(cipherText);
      changed[at] ^= 0x10;
      const ours = ml_kem768_x25519.decapsulate(changed, seed);
      expect(hex(ours), `byte ${at}`).not.toBe(hex(sharedSecret));
      expect(hex(ours), `byte ${at}`).toBe(hex(refDecapsulate(changed, seed)));
    }
  });

  it("opens a grant of share.ts: its keys are sealed under exactly X-Wing's shared secret", async () => {
    const project = 'calendar';
    const owner = await deriveIdentity((await importAccountKeys(Uint8Array.from({ length: 32 }, (_, i) => i))).data);
    const member = await deriveIdentity((await importAccountKeys(Uint8Array.from({ length: 32 }, (_, i) => 255 - i))).data);
    const ownerCard = await readCard(await makeCard(owner, project, 'owner'), project, 'owner');
    const memberCard = await readCard(await makeCard(member, project, 'member'), project, 'member');
    // The card's encryption key is X-Wing's key pair of the identity's seed.
    expect(hex(memberCard.kemPublic)).toBe(hex(refXWingKeys(member.kemSeed).pk));
    const place = { projectId: project, calendarId: '0f1e2d3c4b5a69788796a5b4c3d2e1f0', ownerId: 'owner', memberId: 'member' };
    const ck = crypto.getRandomValues(new Uint8Array(32));
    const text = await makeGrant(owner, place, memberCard, [{ g: 0, k: ck }]);
    const grant = JSON.parse(text) as { ct: string; w: string };
    const ss = refDecapsulate(Buffer.from(grant.ct, 'base64'), member.kemSeed);
    const inner = await openJson<{ keys: { g: number; k: string }[] }>(Uint8Array.from(ss), KIND.shareGrant, { projectId: project, scope: 'share', id: place.calendarId, ownerId: 'member' }, grant.w);
    expect(inner.keys).toEqual([{ g: 0, k: Buffer.from(ck).toString('base64') }]);
    expect((await openGrant(member, text, place, ownerCard)).map(({ g, k }) => [g, hex(k)])).toEqual([[0, hex(ck)]]);
  });
});
