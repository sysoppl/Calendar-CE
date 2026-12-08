// Compatibility with the hosted edition's 1.15.3, the last version before
// sharing, whose apps stay in use: the envelope of this version against a
// frozen copy of the envelope of 1.15.3 (below: the code of
// src/lib/crypto/envelope.ts of that release, verbatim but for its comments;
// it uses the same encoding and primitives, which 1.16 did not change).
//
// 1.16 added the key generation of shared calendars (keyGen) and the kind 6
// (share grant). What must hold for everything else, in both directions:
// - an account's own value (generation 0, kinds 1 to 5) is sealed byte for
//   byte as 1.15.3 seals it, and 1.15.3 opens what this version seals;
// - this version opens every value 1.15.3 sealed, with the same result and
//   the same errors, and judges every header as 1.15.3 did;
// - a value of a shared calendar (another generation) is never misread by
//   1.15.3: it refuses it as written by a newer version ('version'), as it
//   always did for a key generation other than 0.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { concat, fromBase64, toBase64, utf8, wipe, type Bytes } from './encoding';
import { envelopeScheme, open, seal, sealWithSalt, type Context, type Kind } from './envelope';
import { CryptoError } from './errors';
import { importAccountKeys } from './keys';
import { equalBytes, hkdf, hkdfKey, randomBytes, sha256 } from './primitives';

// ---------------------------------------------------------------------------
// The envelope of 1.15.3, frozen. Do not change: it is what those apps run.

const V1153 = (() => {
  type Kind1153 = 1 | 2 | 3 | 4 | 5;
  const VERSION = 1;
  const SUITE = 1;
  const PADDING = 1;
  const KEY_LENGTH = 32;
  const HEADER_LENGTH = 8;
  const SALT_LENGTH = 32;
  const COMMIT_LENGTH = 32;
  const NONCE_LENGTH = 12;
  const TAG_LENGTH = 16;
  const SALT_OFFSET = HEADER_LENGTH;
  const COMMIT_OFFSET = SALT_OFFSET + SALT_LENGTH;
  const BODY_OFFSET = COMMIT_OFFSET + COMMIT_LENGTH;
  const PREFIX_LENGTH = 4;
  const BLOCK = 512;
  const BLOCK_LIMIT = 8192;
  const MAGIC = utf8('CAL1');
  const ROW_INFO = utf8('cal/v1/row');
  const CONTEXT_FIELDS = ['projectId', 'scope', 'id', 'ownerId'] as const;
  const MAX_PLAINTEXT_BYTES = 16 * 1024 * 1024;

  function padTo(length: number): number {
    if (length <= BLOCK_LIMIT) return Math.ceil(length / BLOCK) * BLOCK;
    const e = 31 - Math.clz32(length);
    const s = 32 - Math.clz32(e);
    const mask = (1 << (e - s)) - 1;
    return (length + mask) & ~mask;
  }

  function paddedLength(plaintextBytes: number): number {
    return padTo(PREFIX_LENGTH + plaintextBytes);
  }

  function checkKind(kind: Kind1153): void {
    if (!Number.isInteger(kind) || kind < 1 || kind > 5) throw new CryptoError('format', 'Unknown kind of value');
  }

  function field(bytes: Uint8Array): Bytes {
    if (bytes.length > 0xffff) throw new CryptoError('format', 'A context field is too long');
    const out = new Uint8Array(2 + bytes.length);
    out[0] = bytes.length >>> 8;
    out[1] = bytes.length & 0xff;
    out.set(bytes, 2);
    return out;
  }

  function associatedData(header: Uint8Array, ctx: Context): Bytes {
    const parts = [field(MAGIC), field(header)];
    for (const name of CONTEXT_FIELDS) {
      const value = ctx?.[name];
      if (typeof value !== 'string' || value === '') throw new CryptoError('format', `Context field ${name} is missing`);
      parts.push(field(utf8(value)));
    }
    return concat(...parts);
  }

  async function baseKey(key: CryptoKey | Uint8Array): Promise<CryptoKey> {
    if (ArrayBuffer.isView(key)) {
      if (key.byteLength !== KEY_LENGTH) throw new CryptoError('format', 'A raw key must be 32 bytes');
      return hkdfKey(key);
    }
    if (key?.algorithm?.name !== 'HKDF' || !key.usages.includes('deriveBits')) throw new CryptoError('format', 'The key cannot derive row keys');
    return key;
  }

  async function rowKeys(key: CryptoKey | Uint8Array, rowSalt: Uint8Array, aad: Uint8Array): Promise<{ key: CryptoKey; commit: Bytes; nonce: Bytes }> {
    const info = concat(ROW_INFO, await sha256(aad));
    const okm = await hkdf(await baseKey(key), info, KEY_LENGTH + COMMIT_LENGTH + NONCE_LENGTH, rowSalt);
    try {
      return {
        key: await crypto.subtle.importKey('raw', okm.subarray(0, KEY_LENGTH), 'AES-GCM', false, ['encrypt', 'decrypt']),
        commit: okm.slice(KEY_LENGTH, KEY_LENGTH + COMMIT_LENGTH),
        nonce: okm.slice(KEY_LENGTH + COMMIT_LENGTH),
      };
    } finally {
      wipe(okm);
    }
  }

  async function sealWithSalt(key: CryptoKey | Uint8Array, kind: Kind1153, ctx: Context, plaintext: Uint8Array, rowSalt: Uint8Array): Promise<string> {
    checkKind(kind);
    if (!ArrayBuffer.isView(plaintext)) throw new CryptoError('format', 'The plaintext must be bytes');
    if (plaintext.byteLength > MAX_PLAINTEXT_BYTES) throw new CryptoError('format', 'The plaintext is too large');
    if (rowSalt.length !== SALT_LENGTH) throw new CryptoError('format', 'The row salt must be 32 bytes');
    const bytes = new Uint8Array(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength);
    const header = Uint8Array.of(VERSION, SUITE, kind, PADDING, 0, 0, 0, 0);
    const aad = associatedData(header, ctx);
    const row = await rowKeys(key, rowSalt, aad);
    const padded = new Uint8Array(paddedLength(bytes.length));
    new DataView(padded.buffer).setUint32(0, bytes.length);
    padded.set(bytes, PREFIX_LENGTH);
    try {
      const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: row.nonce, additionalData: aad, tagLength: TAG_LENGTH * 8 }, row.key, padded);
      return toBase64(concat(header, rowSalt, row.commit, new Uint8Array(body)));
    } finally {
      wipe(padded);
    }
  }

  function unknownScheme(envelope: Uint8Array): string | null {
    if (envelope[0] !== VERSION) return 'Unknown envelope version';
    if (envelope[1] !== SUITE) return 'Unknown cipher suite';
    if (envelope[3] !== PADDING) return 'Unknown padding scheme';
    if ((envelope[4] | envelope[5] | envelope[6] | envelope[7]) !== 0) return 'Unknown key generation';
    return null;
  }

  function envelopeScheme(text: string): 'known' | 'unknown' | 'malformed' {
    let envelope: Bytes;
    try {
      envelope = fromBase64(text);
    } catch {
      return 'malformed';
    }
    if (envelope.length < HEADER_LENGTH) return 'malformed';
    return unknownScheme(envelope) ? 'unknown' : 'known';
  }

  async function open(key: CryptoKey | Uint8Array, kind: Kind1153, ctx: Context, text: string): Promise<Bytes> {
    checkKind(kind);
    const envelope = fromBase64(text);
    if (envelope.length < HEADER_LENGTH) throw new CryptoError('format', 'The envelope is truncated');
    const unknown = unknownScheme(envelope);
    if (unknown) throw new CryptoError('version', unknown);
    const paddedSize = envelope.length - BODY_OFFSET - TAG_LENGTH;
    if (paddedSize < BLOCK || padTo(paddedSize) !== paddedSize) throw new CryptoError('format', 'The envelope is truncated or has an impossible length');
    if (envelope[2] !== kind) throw new CryptoError('auth', 'The envelope holds another kind of value');
    const aad = associatedData(envelope.subarray(0, HEADER_LENGTH), ctx);
    const row = await rowKeys(key, envelope.subarray(SALT_OFFSET, COMMIT_OFFSET), aad);
    if (!equalBytes(row.commit, envelope.subarray(COMMIT_OFFSET, BODY_OFFSET))) {
      throw new CryptoError('auth', 'Wrong key or wrong place for this envelope');
    }
    let padded: Bytes;
    try {
      const params = { name: 'AES-GCM', iv: row.nonce, additionalData: aad, tagLength: TAG_LENGTH * 8 };
      padded = new Uint8Array(await crypto.subtle.decrypt(params, row.key, envelope.subarray(BODY_OFFSET)));
    } catch {
      throw new CryptoError('auth', 'The envelope failed authentication');
    }
    try {
      const length = new DataView(padded.buffer).getUint32(0);
      if (length > padded.length - PREFIX_LENGTH || padTo(PREFIX_LENGTH + length) !== padded.length) {
        throw new CryptoError('format', 'Wrong length prefix');
      }
      let rest = 0;
      for (let i = PREFIX_LENGTH + length; i < padded.length; i++) rest |= padded[i];
      if (rest !== 0) throw new CryptoError('format', 'Non-zero padding');
      return padded.slice(PREFIX_LENGTH, PREFIX_LENGTH + length);
    } finally {
      wipe(padded);
    }
  }

  return { sealWithSalt, envelopeScheme, open };
})();

// ---------------------------------------------------------------------------

interface Vectors {
  envelopes: { name: string; kind: Kind; key: string; rowSalt: string; context: Context; plaintext: string; envelope: string; keyGen?: number }[];
  rejects: { name: string; kind: Kind; key: string; context: Context; envelope: string; keyGen?: number; error: string }[];
}

const vectors = JSON.parse(readFileSync(fileURLToPath(new URL('./vectors.json', import.meta.url)), 'utf8')) as Vectors;
const hexBytes = (hex: string): Bytes => Uint8Array.from(Buffer.from(hex, 'hex'));
const OWN_KINDS = [1, 2, 3, 4, 5] as const;

async function outcome(promise: Promise<Uint8Array>): Promise<string> {
  try {
    return `opened ${toBase64(await promise)}`;
  } catch (err) {
    return err instanceof CryptoError ? err.code : `unexpected ${String(err)}`;
  }
}

describe('the envelope of 1.15.3, whose apps stay in use', () => {
  it('seals an account\'s own values byte for byte as this version does, and each opens what the other sealed', async () => {
    const keys = await importAccountKeys(randomBytes(32));
    const lengths = [0, 1, 507, 508, 509, 4096, 8187, 8188, 8189, 9000, 60000];
    await Promise.all(
      lengths.map(async (length, i) => {
        const kind = OWN_KINDS[i % OWN_KINDS.length];
        // The account's working key as most values use it, and raw bytes as a key wrap or the hosted edition's Android app does.
        const key = i % 2 === 0 ? keys.data : randomBytes(32);
        const ctx: Context = { projectId: 'calendar', scope: kind === 4 ? 'prefs' : 'objects', id: `row-${i}-ż`, ownerId: `user-${length}` };
        const plaintext = randomBytes(length);
        const salt = randomBytes(32);
        const ours = await sealWithSalt(key, kind, ctx, plaintext, salt);
        expect(await V1153.sealWithSalt(key, kind, ctx, plaintext, salt), `length ${length}`).toBe(ours);
        expect(await V1153.open(key, kind, ctx, ours), `length ${length}`).toEqual(plaintext);
        expect(await V1153.open(key, kind, ctx, await seal(key, kind, ctx, plaintext)), `length ${length}`).toEqual(plaintext);
        expect(await open(key, kind, ctx, await V1153.sealWithSalt(key, kind, ctx, plaintext, randomBytes(32))), `length ${length}`).toEqual(plaintext);
        expect(envelopeScheme(ours)).toBe(V1153.envelopeScheme(ours));
      }),
    );
  });

  it('reads every envelope of the vectors as this version does when nobody names a generation, and seals the ones of generation 0 alike', async () => {
    for (const v of vectors.envelopes) {
      const key = hexBytes(v.key);
      const plaintext = fromBase64(v.plaintext);
      expect(V1153.envelopeScheme(v.envelope), v.name).toBe(envelopeScheme(v.envelope));
      if (v.kind === 6) {
        // A share grant: 1.15.3 is never asked for one, and it takes it for no value of its own.
        for (const kind of OWN_KINDS) expect(await outcome(V1153.open(key, kind, v.context, v.envelope)), v.name).toBe('auth');
        continue;
      }
      expect(await outcome(V1153.open(key, v.kind as 1, v.context, v.envelope)), v.name).toBe(await outcome(open(key, v.kind, v.context, v.envelope)));
      if ((v.keyGen ?? 0) === 0) {
        expect(await V1153.sealWithSalt(key, v.kind as 1, v.context, plaintext, hexBytes(v.rowSalt)), v.name).toBe(v.envelope);
        expect(await V1153.open(key, v.kind as 1, v.context, v.envelope), v.name).toEqual(plaintext);
      } else {
        // A shared calendar's value: refused as a newer version's, never misread, and opened here only for its generation.
        expect(V1153.envelopeScheme(v.envelope), v.name).toBe('unknown');
        expect(await outcome(V1153.open(key, v.kind as 1, v.context, v.envelope)), v.name).toBe('version');
        expect(await open(key, v.kind, v.context, v.envelope, v.keyGen), v.name).toEqual(plaintext);
      }
    }
  });

  it('refuses every reject vector as this version does when generation 0 is expected', async () => {
    for (const r of vectors.rejects) {
      if (r.keyGen !== undefined && r.keyGen !== 0) continue;
      const key = hexBytes(r.key);
      expect(await outcome(V1153.open(key, r.kind as 1, r.context, r.envelope)), r.name).toBe(r.error);
      expect(await outcome(open(key, r.kind, r.context, r.envelope)), r.name).toBe(r.error);
    }
  });

  it('refuses a value of a shared calendar as a newer version\'s, whatever its generation, and so does this version unless told the generation', async () => {
    const key = randomBytes(32);
    const ctx: Context = { projectId: 'calendar', scope: 'sharedObjects', id: '5f1c0d6b8a9e4c3fb2a17d0e6c4b9a58', ownerId: '66f2a1b3c4d5e6f70812' };
    const plaintext = utf8('{"c":"x","d":"BEGIN:VCALENDAR"}');
    for (const g of [1, 2, 255, 256, 65536, 0xffffffff]) {
      for (const kind of OWN_KINDS) {
        const text = await seal(key, kind, ctx, plaintext, g);
        expect(V1153.envelopeScheme(text)).toBe('unknown');
        expect(await outcome(V1153.open(key, kind, ctx, text))).toBe('version');
        expect(await outcome(open(key, kind, ctx, text))).toBe('version');
        expect(await open(key, kind, ctx, text, g)).toEqual(plaintext);
      }
    }
  });
});
