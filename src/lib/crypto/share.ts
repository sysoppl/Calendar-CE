// Sharing a calendar between accounts (protocol v1, documents of version 2).
// Everything here stays end-to-end encrypted: the server only ever holds
// cards, grants, rosters and sealed values it cannot read, and whatever it
// changes in them is caught here.
//
// Identity. Every account has one, derived from its data key, so it is the
// same on every device and never stored anywhere:
//
//   kemSeed  = HKDF(K_data, "cal/v1/share/kem", 32)    X-Wing (ML-KEM-768 + X25519) key pair: keygen(kemSeed)
//   sigSeed  = HKDF(K_data, "cal/v1/share/sig", 32)    Ed25519 key pair; sigSeed is the secret key
//   pqSeed   = HKDF(K_data, "cal/v1/share/mldsa", 32)  ML-DSA-65 key pair: ML-DSA.KeyGen_internal(pqSeed) (FIPS 204)
//   ownKey   = HKDF(K_data, "cal/v1/share/own", 32)    the account's own: authenticates its rosters and its grants to itself
//   card     = {"v":2,"u":userId,"k":b64(kemPublic),"s":b64(sigPublic),"q":b64(pqPublic),"p":b64(selfSignature)}
//              selfSignature over "cal/v1/share/card" ‖ F(projectId) ‖ F(u) ‖ F(kemPublic) ‖ F(sigPublic) ‖ F(pqPublic)
//   cardId   = hex(SHA-256(kemPublic ‖ sigPublic ‖ pqPublic))
//
// Signatures are hybrid, Ed25519 and ML-DSA-65 together, and count only when
// both halves hold (no form with one half is read anywhere). Both sign the
// same bytes, the document's message M behind a label that names the pair:
//
//   M'        = "cal/v1/share/ed25519+ml-dsa-65" ‖ M
//   signature = Ed25519.Sign(sigSeed, M') ‖ ML-DSA-65.Sign(pqSecret, M', ctx = "cal/v1/share")   64 + 3309 = 3373 bytes
//
// Each M starts with a label of its own and fixes every field it covers, so a
// half cannot be moved to another document or kind of document, and a
// signature of one half alone is never complete. ML-DSA signs hedged (FIPS
// 204's default: fresh randomness mixed into the nonce), so that a fault or a
// leak in the signing of one message tells nothing about another; Ed25519 is
// deterministic (RFC 8032). Ed25519 signatures are checked strictly (RFC
// 8032, no ZIP 215 leniency).
//
// The safety number (Signal's numeric fingerprint) lets two people check
// that the cards they were given are each other's, which is what stops a
// server that hands out keys of its own: per person h = SHA-512(0x0000 ‖ key ‖
// utf8(userId) ‖ key), then 5199 times h = SHA-512(h ‖ key), with key = the 32
// bytes of the cardId (so every public key of the card); the first 30 bytes
// of h as six 5-byte big-endian numbers mod 100000, five digits each. The two
// 30-digit halves, sorted, give 60 digits; each half is about 100 bits.
//
// Calendar keys. A shared calendar has a key per generation, CK_g (32 random
// bytes); a new generation starts whenever somebody loses access. Values
// sealed with a generation's keys name it in the envelope header (keyGen).
//
//   K_sdata  = HKDF(CK_g, "cal/v1/share/data", 32)        calendar and object rows
//   K_srem   = HKDF(CK_g, "cal/v1/share/reminders", 32)   the reminder digest
//   K_sids   = HKDF(CK_0, "cal/v1/share/ids", 32)         HMAC key for object row ids, always of generation 0
//
// Grant: how the owner hands the keys to a member (and to the owner's own
// other devices, as a grant to the owner):
//
//   (ct, ss) = X-Wing.encapsulate(member's kemPublic)
//   kw       = ss; for the owner's own grant HKDF(ss, salt = ownKey, "cal/v1/share/own-grant", 32), which only the
//              account can make, so that no grant of anybody else's ever adds a key to the owner's own calendar
//   w        = envelope of kind 6 under kw, context {projectId, "share", calendarId, memberId},
//              plaintext {"v":2,"c":calendarId,"o":ownerId,"keys":[{"g":g,"k":b64(CK_g)},…]} (generation 0 always, it
//              names the rows; then the newest 63 others, 64 at most)
//   grant    = {"v":2,"c":…,"o":…,"m":…,"ct":b64(ct),"w":w,"sig":b64(signature)}, signed by the owner over
//              "cal/v1/share/grant" ‖ F(projectId) ‖ F(c) ‖ F(o) ‖ F(m) ‖ F(ct) ‖ F(utf8(w))
//
// Roster: who may read and who may write, signed by the owner. Members are
// named with their small Ed25519 key and the hash of their ML-DSA key (the
// keys themselves would not fit): a value they write carries the ML-DSA key,
// which is taken only when it has that hash.
//
//   body     = {"v":2,"c","o","n":version,"g":generation,
//               "members":[{"u","r":"r"|"w","s":b64(sigPublic),"q":hex(SHA-256(pqPublic)),"k":cardId}],
//               "former":[{"u","s","q","g":generation from which their writes no longer count}],"at":ms}
//   roster   = {"b":body as a string,"sig":b64(signature),"own":b64(tag)}
//              signature over "cal/v1/share/roster" ‖ F(projectId) ‖ u32(byte length) ‖ utf8(body);
//              tag = HMAC-SHA-256(HKDF(ownKey, "cal/v1/share/own-roster", 32), the same bytes), checked by the owner's
//              own devices only: no roster the account did not make is ever taken for its own calendar
//
// Author signatures: every value written to a shared calendar is signed by
// whoever wrote it, so that a member who may only read cannot forge one, not
// even together with the server:
//
//   item     "cal/v1/share/item"   ‖ F(projectId) ‖ F(calendarId) ‖ F(rowId) ‖ F(authorId) ‖ u32(g) ‖ SHA-256(utf8(content))
//   meta     "cal/v1/share/meta"   ‖ F(projectId) ‖ F(calendarId) ‖ F(authorId) ‖ u32(g) ‖ SHA-256(utf8(content))
//   digest   "cal/v1/share/digest" ‖ F(projectId) ‖ F(calendarId) ‖ F(authorId) ‖ u32(g) ‖ SHA-256(utf8(content))
//
// authorId is the `a` the value names (the owner's for meta): a signature is
// bound to its author by what it signs, not only by the keys it verifies with.
//
// F(x) = byte length as u16 BE ‖ x, as in the envelope; u32 is big-endian;
// text is UTF-8 and the labels stand in front without a length.
//
// The libraries (all MIT) are loaded the first time a function here needs
// them, so an app that never shares never downloads them: `@noble/curves`
// (Ed25519, and X25519 inside X-Wing) and `@noble/hashes` (SHA-512), both
// audited independently; and `@noble/post-quantum` (ML-KEM-768, the X-Wing
// combiner and ML-DSA-65), which has not been audited independently yet
// (only by its own author, as its README says) and is not constant-time.
import { concat, fromBase64, fromHex, fromUtf8, toBase64, toHex, utf8, wipe, type Bytes } from './encoding';
import { KIND, MAX_KEY_GENERATION, openJson, sealWithSalt, type Context } from './envelope';
import { CryptoError } from './errors';
import { equalBytes, hkdf, hkdfKey, hmac, hmacKey, randomBytes, sha256 } from './primitives';

// ---------------------------------------------------------------------------
// Sizes and limits

const KEY_LENGTH = 32;
const KEM_PUBLIC_LENGTH = 1216;
const KEM_CIPHERTEXT_LENGTH = 1120;
const SIG_PUBLIC_LENGTH = 32;
const ED_SIGNATURE_LENGTH = 64;
/** ML-DSA-65 (FIPS 204): public key, expanded secret key, signature. */
const PQ_PUBLIC_LENGTH = 1952;
const PQ_SECRET_LENGTH = 4032;
const PQ_SIGNATURE_LENGTH = 3309;
/** A hybrid signature: Ed25519 ‖ ML-DSA-65. */
const SIGNATURE_LENGTH = ED_SIGNATURE_LENGTH + PQ_SIGNATURE_LENGTH;
const TAG_LENGTH = 32;
const SALT_LENGTH = 32;
const FINGERPRINT_ITERATIONS = 5200;
/** The version of every document of this file (cards, grants and what they hold, rosters). */
const VERSION = 2;

/** The most generations a grant carries: generation 0 always, and the newest 63 others (older ones are left out). */
export const MAX_GRANT_KEYS = 64;
/** The most people a roster lists as members, and as former members. */
export const MAX_ROSTER_MEMBERS = 20;
export const MAX_ROSTER_FORMER = 50;
/**
 * The longest texts of each kind, in characters (all ASCII). With every id at
 * its longest (128 characters) the largest possible card is 8 942 characters,
 * grant 13 376 (64 keys) and roster 26 508 (20 members, 50 former members);
 * docs/ENCRYPTION.md has the sums.
 */
export const MAX_CARD_LENGTH = 10_240;
export const MAX_GRANT_LENGTH = 16_384;
export const MAX_ROSTER_LENGTH = 32_768;
/** The longest id (user, calendar, row) taken here. */
const MAX_ID_LENGTH = 128;

const SHARE_SCOPE = 'share';
/** In front of every message both halves of a signature sign: names the pair of algorithms. */
const HYBRID_LABEL = 'cal/v1/share/ed25519+ml-dsa-65';
/** ML-DSA's own context string (FIPS 204), on every signature of this file. */
const PQ_CONTEXT = 'cal/v1/share';

// ---------------------------------------------------------------------------
// The libraries, loaded on first use

interface Libraries {
  xwing: (typeof import('@noble/post-quantum/hybrid.js'))['ml_kem768_x25519'];
  mldsa: (typeof import('@noble/post-quantum/ml-dsa.js'))['ml_dsa65'];
  ed25519: (typeof import('@noble/curves/ed25519.js'))['ed25519'];
  sha512: (typeof import('@noble/hashes/sha2.js'))['sha512'];
}

let libraries: Promise<Libraries> | undefined;

function load(): Promise<Libraries> {
  libraries ??= Promise.all([import('@noble/post-quantum/hybrid.js'), import('@noble/post-quantum/ml-dsa.js'), import('@noble/curves/ed25519.js'), import('@noble/hashes/sha2.js')]).then(
    ([hybrid, dsa, curves, hashes]) => ({ xwing: hybrid.ml_kem768_x25519, mldsa: dsa.ml_dsa65, ed25519: curves.ed25519, sha512: hashes.sha512 }),
    (error: unknown) => {
      // A failed download (offline) is tried again next time.
      libraries = undefined;
      throw error;
    },
  );
  return libraries;
}

// ---------------------------------------------------------------------------
// Helpers

function formatError(message: string): CryptoError {
  return new CryptoError('format', message);
}

function authError(message: string): CryptoError {
  return new CryptoError('auth', message);
}

/** A copy that is a plain `Bytes`, whatever the library handed back. */
function own(bytes: Uint8Array): Bytes {
  return Uint8Array.from(bytes);
}

function field(value: string | Uint8Array): Bytes {
  const bytes = typeof value === 'string' ? utf8(value) : value;
  if (bytes.length > 0xffff) throw formatError('A field is too long');
  const out = new Uint8Array(2 + bytes.length);
  out[0] = bytes.length >>> 8;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function u32(value: number): Bytes {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

function checkId(value: unknown, what: string): asserts value is string {
  if (!isId(value)) throw formatError(`The ${what} is missing or too long`);
}

function isGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_KEY_GENERATION;
}

function checkGeneration(value: unknown): asserts value is number {
  if (!isGeneration(value)) throw formatError('A key generation must be a whole number from 0 to 2^32 - 1');
}

/** A byte array of this length. Not `instanceof`: in a DOM test environment the arrays may come from another realm. */
function isBytes(value: unknown, length: number): value is Uint8Array {
  return ArrayBuffer.isView(value) && (value as Uint8Array).BYTES_PER_ELEMENT === 1 && value.byteLength === length;
}

/** Standard base64 of exactly `length` bytes. */
function bytesOf(value: unknown, length: number, what: string): Bytes {
  if (typeof value !== 'string') throw formatError(`The ${what} is missing`);
  const bytes = fromBase64(value);
  if (bytes.length !== length) throw formatError(`The ${what} has the wrong size`);
  return bytes;
}

function checkKey(key: Uint8Array): Uint8Array {
  if (!isBytes(key, KEY_LENGTH)) throw formatError('A calendar key must be 32 bytes');
  return key;
}

/**
 * A JSON object with exactly these members. A `v` other than this file's
 * version is reported as a newer version when it is a larger whole number,
 * so that what a newer app wrote is not taken for damage; an older one (or
 * none) is damage.
 */
function parseObject(text: unknown, maxLength: number, keys: readonly string[], what: string, versioned = true): Record<string, unknown> {
  if (typeof text !== 'string' || text.length > maxLength) throw formatError(`The ${what} is missing or too long`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw formatError(`The ${what} is not JSON`);
  }
  return checkObject(value, keys, what, versioned);
}

function checkObject(value: unknown, keys: readonly string[], what: string, versioned = true): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw formatError(`The ${what} is not an object`);
  const record = value as Record<string, unknown>;
  if (versioned && record.v !== VERSION) {
    if (typeof record.v === 'number' && Number.isInteger(record.v) && record.v > VERSION) throw new CryptoError('version', `The ${what} was written by a newer version`);
    throw formatError(`The ${what} has no version this app reads`);
  }
  const present = Object.keys(record);
  if (present.length !== keys.length || !keys.every((key) => Object.hasOwn(record, key))) throw formatError(`The ${what} has the wrong members`);
  return record;
}

/** The secret halves an identity signs with. */
interface Signer {
  sigSecret: Uint8Array;
  pqSecret: Uint8Array;
}

/** The public keys a hybrid signature is checked with. */
interface Verifier {
  sigPublic: Uint8Array;
  pqPublic: Uint8Array;
}

function hybridMessage(message: Uint8Array): Bytes {
  return concat(utf8(HYBRID_LABEL), message);
}

/**
 * Both halves over the same bytes. `random` is ML-DSA's 32 bytes of
 * randomness (FIPS 204 `rnd`): fresh ones when not given (hedged); all zero
 * for the deterministic variant (test vectors only).
 */
async function sign(signer: Signer, message: Uint8Array, random?: Uint8Array): Promise<Bytes> {
  const { ed25519, mldsa } = await load();
  const signed = hybridMessage(message);
  const context = utf8(PQ_CONTEXT);
  const classic = ed25519.sign(signed, signer.sigSecret);
  // Without `extraEntropy` the library draws the 32 bytes itself (crypto.getRandomValues).
  const quantum = mldsa.sign(signed, signer.pqSecret, random === undefined ? { context } : { context, extraEntropy: random });
  return concat(classic, quantum);
}

/** Throws CryptoError('auth') unless both halves of `signature` are valid signatures of `message` by `keys`. */
async function verifySignature(keys: Verifier, message: Uint8Array, signature: Uint8Array, what: string): Promise<void> {
  const { ed25519, mldsa } = await load();
  let valid = false;
  if (isBytes(signature, SIGNATURE_LENGTH) && isBytes(keys?.sigPublic, SIG_PUBLIC_LENGTH) && isBytes(keys.pqPublic, PQ_PUBLIC_LENGTH)) {
    const signed = hybridMessage(message);
    try {
      // Both, always: neither half is enough, and neither is skipped when the other fails.
      const classic = ed25519.verify(signature.subarray(0, ED_SIGNATURE_LENGTH), signed, keys.sigPublic, { zip215: false });
      const quantum = mldsa.verify(signature.subarray(ED_SIGNATURE_LENGTH), signed, keys.pqPublic, { context: utf8(PQ_CONTEXT) });
      valid = classic && quantum;
    } catch {
      // A public key or signature that is not even well formed.
      valid = false;
    }
  }
  if (!valid) throw authError(`The ${what} is not signed by the right person`);
}

/** Hex SHA-256 of an ML-DSA public key: how a roster names it. */
async function pqHashOf(pqPublic: Uint8Array): Promise<string> {
  return toHex(await sha256(pqPublic));
}

// ---------------------------------------------------------------------------
// Identity

/**
 * An account's sharing identity. `kemSeed`, `sigSecret`, `pqSecret` and
 * `ownKey` are secret: keep them in memory only, and overwrite them
 * (`forgetIdentity`) when done.
 */
export interface ShareIdentity {
  /** The X-Wing decapsulation key: the 32-byte seed of the key pair. */
  kemSeed: Bytes;
  /** The Ed25519 secret key (its 32-byte seed). */
  sigSecret: Bytes;
  /** The ML-DSA-65 secret key, expanded from its seed (4032 bytes). */
  pqSecret: Bytes;
  /** The account's own key for what only it checks: the tag of its rosters, the key of its grants to itself. */
  ownKey: Bytes;
  /** X-Wing public key, 1216 bytes. */
  kemPublic: Bytes;
  /** Ed25519 public key, 32 bytes. */
  sigPublic: Bytes;
  /** ML-DSA-65 public key, 1952 bytes. */
  pqPublic: Bytes;
}

function checkIdentity(identity: ShareIdentity): void {
  if (
    !isBytes(identity?.kemSeed, KEY_LENGTH) ||
    !isBytes(identity.sigSecret, KEY_LENGTH) ||
    !isBytes(identity.pqSecret, PQ_SECRET_LENGTH) ||
    !isBytes(identity.ownKey, KEY_LENGTH) ||
    !isBytes(identity.kemPublic, KEM_PUBLIC_LENGTH) ||
    !isBytes(identity.sigPublic, SIG_PUBLIC_LENGTH) ||
    !isBytes(identity.pqPublic, PQ_PUBLIC_LENGTH)
  ) {
    throw formatError('Not a sharing identity');
  }
}

/**
 * The sharing identity of an account, from its data key K_data (the HKDF
 * base key of `importAccountKeys`, or its 32 raw bytes). The same key always
 * gives the same identity.
 */
export async function deriveIdentity(dataKey: CryptoKey | Uint8Array): Promise<ShareIdentity> {
  let base: CryptoKey | Uint8Array;
  if (ArrayBuffer.isView(dataKey)) base = checkKey(dataKey);
  else if (dataKey?.algorithm?.name === 'HKDF' && dataKey.usages.includes('deriveBits')) base = dataKey;
  else throw formatError('The key cannot derive an identity');
  const { xwing, mldsa, ed25519 } = await load();
  const kemSeed = await hkdf(base, 'cal/v1/share/kem', KEY_LENGTH);
  const sigSecret = await hkdf(base, 'cal/v1/share/sig', KEY_LENGTH);
  const pqSeed = await hkdf(base, 'cal/v1/share/mldsa', KEY_LENGTH);
  const ownKey = await hkdf(base, 'cal/v1/share/own', KEY_LENGTH);
  try {
    const pair = xwing.keygen(kemSeed);
    const kemPublic = own(pair.publicKey);
    // The library's secret key is the seed again; this copy is not needed.
    if (pair.secretKey !== kemSeed) wipe(pair.secretKey);
    const dsa = mldsa.keygen(pqSeed);
    const pqSecret = own(dsa.secretKey);
    wipe(dsa.secretKey);
    return { kemSeed, sigSecret, pqSecret, ownKey, kemPublic, sigPublic: own(ed25519.getPublicKey(sigSecret)), pqPublic: own(dsa.publicKey) };
  } catch (error) {
    wipe(kemSeed, sigSecret, ownKey);
    throw error;
  } finally {
    wipe(pqSeed);
  }
}

/** Overwrites the secret halves of an identity. */
export function forgetIdentity(identity: ShareIdentity | undefined): void {
  wipe(identity?.kemSeed, identity?.sigSecret, identity?.pqSecret, identity?.ownKey);
}

// ---------------------------------------------------------------------------
// Cards

/** A card that was read and checked. */
export interface ShareCard {
  userId: string;
  kemPublic: Bytes;
  sigPublic: Bytes;
  pqPublic: Bytes;
  /** How a roster names `pqPublic`: hex SHA-256 of it. */
  pqHash: string;
  /** `cardId` of the card. */
  id: string;
}

function cardMessage(projectId: string, userId: string, kemPublic: Uint8Array, sigPublic: Uint8Array, pqPublic: Uint8Array): Bytes {
  return concat(utf8('cal/v1/share/card'), field(projectId), field(userId), field(kemPublic), field(sigPublic), field(pqPublic));
}

function checkCard(card: ShareCard, what: string): void {
  if (!isId(card?.userId) || !isBytes(card.kemPublic, KEM_PUBLIC_LENGTH) || !isBytes(card.sigPublic, SIG_PUBLIC_LENGTH) || !isBytes(card.pqPublic, PQ_PUBLIC_LENGTH)) {
    throw formatError(`The ${what} is not a card`);
  }
}

/** The public card of an identity, signed by itself, as text. `random` is for test vectors only (see `sign`). */
export async function makeCard(identity: ShareIdentity, projectId: string, userId: string, random?: Uint8Array): Promise<string> {
  checkIdentity(identity);
  checkId(projectId, 'project id');
  checkId(userId, 'user id');
  const signature = await sign(identity, cardMessage(projectId, userId, identity.kemPublic, identity.sigPublic, identity.pqPublic), random);
  return JSON.stringify({ v: VERSION, u: userId, k: toBase64(identity.kemPublic), s: toBase64(identity.sigPublic), q: toBase64(identity.pqPublic), p: toBase64(signature) });
}

/**
 * Reads a card and checks that it is whole, that it is `expectUserId`'s and
 * that it is signed by its own keys (both halves). That proves the card was
 * made by whoever holds the keys, not that these are the person's real keys:
 * only pinning the first card the account acts on and the safety number do
 * that.
 */
export async function readCard(text: string, projectId: string, expectUserId: string): Promise<ShareCard> {
  checkId(projectId, 'project id');
  const card = parseObject(text, MAX_CARD_LENGTH, ['v', 'u', 'k', 's', 'q', 'p'], 'card');
  checkId(card.u, 'user id of the card');
  const kemPublic = bytesOf(card.k, KEM_PUBLIC_LENGTH, 'encryption key of the card');
  const sigPublic = bytesOf(card.s, SIG_PUBLIC_LENGTH, 'signing key of the card');
  const pqPublic = bytesOf(card.q, PQ_PUBLIC_LENGTH, 'post-quantum signing key of the card');
  const signature = bytesOf(card.p, SIGNATURE_LENGTH, 'signature of the card');
  if (card.u !== expectUserId) throw authError('The card belongs to another person');
  await verifySignature({ sigPublic, pqPublic }, cardMessage(projectId, card.u, kemPublic, sigPublic, pqPublic), signature, 'card');
  return { userId: card.u, kemPublic, sigPublic, pqPublic, pqHash: await pqHashOf(pqPublic), id: await cardId({ kemPublic, sigPublic, pqPublic }) };
}

/** The id of a card: hex SHA-256 of its three public keys. */
export async function cardId(card: { kemPublic: Uint8Array; sigPublic: Uint8Array; pqPublic: Uint8Array }): Promise<string> {
  if (!isBytes(card?.kemPublic, KEM_PUBLIC_LENGTH) || !isBytes(card.sigPublic, SIG_PUBLIC_LENGTH) || !isBytes(card.pqPublic, PQ_PUBLIC_LENGTH)) throw formatError('Not the keys of a card');
  return toHex(await sha256(concat(card.kemPublic, card.sigPublic, card.pqPublic)));
}

// ---------------------------------------------------------------------------
// Safety number

/** One person's 30 digits, from the card's id (which covers all its keys). */
async function fingerprint(card: ShareCard): Promise<string> {
  const { sha512 } = await load();
  const key = fromHex(await cardId(card));
  let hash = sha512.create().update(Uint8Array.of(0, 0)).update(key).update(utf8(card.userId)).update(key).digest();
  for (let i = 1; i < FINGERPRINT_ITERATIONS; i++) hash = sha512.create().update(hash).update(key).digest();
  let digits = '';
  for (let chunk = 0; chunk < 6; chunk++) {
    const at = chunk * 5;
    // Five bytes are 40 bits, well inside what a double holds exactly.
    const value = hash[at] * 2 ** 32 + (((hash[at + 1] << 24) | (hash[at + 2] << 16) | (hash[at + 3] << 8) | hash[at + 4]) >>> 0);
    digits += String(value % 100000).padStart(5, '0');
  }
  return digits;
}

/**
 * The safety number of two people: 60 digits, the same whichever of the two
 * computes it, meant to be shown as 12 groups of 5. It changes when either
 * card changes (any of its keys).
 */
export async function safetyNumber(a: ShareCard, b: ShareCard): Promise<string> {
  checkCard(a, 'first card');
  checkCard(b, 'second card');
  const halves = [await fingerprint(a), await fingerprint(b)].sort();
  return halves.join('');
}

// ---------------------------------------------------------------------------
// Calendar keys

/** The key of a new generation: 32 random bytes. The caller owns them. */
export function generateCalendarKey(): Bytes {
  return randomBytes(KEY_LENGTH);
}

/** The working keys of one generation of a shared calendar. */
export interface CalendarKeys {
  /** HKDF base key for `seal`/`open` of the calendar's rows (K_sdata). */
  data: CryptoKey;
  /** HKDF base key for `seal`/`open` of its reminder digest (K_srem). */
  reminders: CryptoKey;
  /** K_srem as raw bytes, for the hosted edition's Android app, which opens the digest natively. The caller owns them. */
  remindersRaw: Bytes;
}

/** The working keys of a generation's key CK_g. The key is left as it is: the caller owns it. */
export async function calendarKeys(ck: Uint8Array): Promise<CalendarKeys> {
  const base = await hkdfKey(checkKey(ck));
  let data: Bytes | undefined;
  let remindersRaw: Bytes | undefined;
  try {
    data = await hkdf(base, 'cal/v1/share/data', KEY_LENGTH);
    remindersRaw = await hkdf(base, 'cal/v1/share/reminders', KEY_LENGTH);
    return { data: await hkdfKey(data), reminders: await hkdfKey(remindersRaw), remindersRaw };
  } catch (error) {
    wipe(remindersRaw);
    throw error;
  } finally {
    wipe(data);
  }
}

/**
 * K_sids, the HMAC key for the object ids of a shared calendar, as raw bytes
 * (the same HMAC as `rowId`, under this key). Always from the key of
 * generation 0, so that an object keeps its id across generations.
 */
export async function calendarIdKey(ck0: Uint8Array): Promise<Bytes> {
  return hkdf(checkKey(ck0), 'cal/v1/share/ids', KEY_LENGTH);
}

// ---------------------------------------------------------------------------
// Grants

/** One generation's calendar key. */
export interface GenerationKey {
  g: number;
  /** CK_g, 32 bytes. */
  k: Bytes;
}

/** Whom a grant is for. `memberId` is the owner's own id for the owner's grant. */
export interface GrantPlace {
  projectId: string;
  calendarId: string;
  ownerId: string;
  memberId: string;
}

function checkPlace(place: GrantPlace): void {
  checkId(place?.projectId, 'project id');
  checkId(place.calendarId, 'calendar id');
  checkId(place.ownerId, 'owner id');
  checkId(place.memberId, 'member id');
}

function grantContext(place: GrantPlace): Context {
  return { projectId: place.projectId, scope: SHARE_SCOPE, id: place.calendarId, ownerId: place.memberId };
}

function grantMessage(place: GrantPlace, cipherText: Uint8Array, wrapped: string): Bytes {
  return concat(utf8('cal/v1/share/grant'), field(place.projectId), field(place.calendarId), field(place.ownerId), field(place.memberId), field(cipherText), field(utf8(wrapped)));
}

/**
 * The key a grant's keys are sealed with: the shared secret of X-Wing; for the
 * owner's grant to themselves bound to the account's own key as well, so that
 * nobody else can make one (not even with every signature forged), and no
 * other key than the account's own ever enters its own calendar.
 */
async function wrapKey(place: GrantPlace, sharedSecret: Uint8Array, ownKey: Uint8Array): Promise<Bytes> {
  if (place.memberId !== place.ownerId) return own(sharedSecret);
  return hkdf(sharedSecret, 'cal/v1/share/own-grant', KEY_LENGTH, ownKey);
}

/**
 * The keys sorted by generation, without duplicates: generation 0 always (the
 * object row ids are derived from it, `calendarIdKey`), and the newest
 * `MAX_GRANT_KEYS - 1` others.
 */
function grantKeys(keys: readonly GenerationKey[]): GenerationKey[] {
  if (!Array.isArray(keys) || keys.length === 0) throw formatError('A grant needs at least one key');
  const sorted = [...keys].sort((a, b) => a.g - b.g);
  for (let i = 0; i < sorted.length; i++) {
    checkGeneration(sorted[i]?.g);
    checkKey(sorted[i].k);
    if (i > 0 && sorted[i].g === sorted[i - 1].g) throw formatError('A generation is given twice');
  }
  if (sorted[0].g !== 0) throw formatError('A grant needs the key of generation 0');
  return [sorted[0], ...sorted.slice(1).slice(-(MAX_GRANT_KEYS - 1))];
}

/**
 * `makeGrant` with the randomness given instead of drawn. For test vectors
 * only: the same `eseed` twice gives the same shared secret twice, and
 * `random` is ML-DSA's (see `sign`).
 */
export async function makeGrantWith(owner: ShareIdentity, place: GrantPlace, member: ShareCard, keys: readonly GenerationKey[], eseed: Uint8Array | undefined, rowSalt: Uint8Array, random?: Uint8Array): Promise<string> {
  checkIdentity(owner);
  checkPlace(place);
  checkCard(member, 'member card');
  if (member.userId !== place.memberId) throw formatError('The card is not the member\'s');
  const kept = grantKeys(keys);
  const { xwing } = await load();
  let sealed: { cipherText: Uint8Array; sharedSecret: Uint8Array };
  try {
    sealed = eseed === undefined ? xwing.encapsulate(member.kemPublic) : xwing.encapsulate(member.kemPublic, eseed);
  } catch {
    throw formatError('The encryption key of the card cannot be used');
  }
  const cipherText = own(sealed.cipherText);
  const plaintext = utf8(JSON.stringify({ v: VERSION, c: place.calendarId, o: place.ownerId, keys: kept.map(({ g, k }) => ({ g, k: toBase64(k) })) }));
  let wrapped: string;
  let key: Bytes | undefined;
  try {
    key = await wrapKey(place, sealed.sharedSecret, owner.ownKey);
    wrapped = await sealWithSalt(key, KIND.shareGrant, grantContext(place), plaintext, rowSalt);
  } finally {
    wipe(plaintext, sealed.sharedSecret, key);
  }
  const signature = await sign(owner, grantMessage(place, cipherText, wrapped), random);
  const text = JSON.stringify({ v: VERSION, c: place.calendarId, o: place.ownerId, m: place.memberId, ct: toBase64(cipherText), w: wrapped, sig: toBase64(signature) });
  if (text.length > MAX_GRANT_LENGTH) throw formatError('The grant is too long');
  return text;
}

/**
 * A grant of the calendar's keys for `member`, whose card the owner has
 * checked and pinned: generation 0, which `keys` must hold, and the newest
 * 63 others of `keys`. Made by the owner only, signed with the owner's
 * identity.
 */
export function makeGrant(owner: ShareIdentity, place: GrantPlace, member: ShareCard, keys: readonly GenerationKey[]): Promise<string> {
  return makeGrantWith(owner, place, member, keys, undefined, randomBytes(SALT_LENGTH));
}

/**
 * A grant for `place.memberId` that nobody can open: made and signed as any
 * grant, but encapsulated to a throwaway X-Wing key whose secret half is
 * dropped at once, around a key drawn at random. The owner gives it to a
 * member who stays in a new generation while their card cannot be checked
 * (it is not the one pinned for them, or not one the owner confirmed): the
 * server takes a new generation only with a grant for everybody in it, and
 * this one hands that member nothing. Their app cannot open it and keeps the
 * keys it had; it gets the new generation once the owner has compared their
 * safety number again.
 */
export async function makeWithheldGrant(owner: ShareIdentity, place: GrantPlace): Promise<string> {
  checkPlace(place);
  if (place.memberId === place.ownerId) throw formatError('The owner\'s own grant is never withheld');
  const { xwing } = await load();
  const seed = randomBytes(KEY_LENGTH);
  let kemPublic: Bytes;
  try {
    const pair = xwing.keygen(seed);
    kemPublic = own(pair.publicKey);
    if (pair.secretKey !== seed) wipe(pair.secretKey);
  } finally {
    wipe(seed);
  }
  const decoy: ShareCard = { userId: place.memberId, kemPublic, sigPublic: new Uint8Array(SIG_PUBLIC_LENGTH), pqPublic: new Uint8Array(PQ_PUBLIC_LENGTH), pqHash: '', id: '' };
  const keys = [{ g: 0, k: randomBytes(KEY_LENGTH) }];
  try {
    return await makeGrant(owner, place, decoy, keys);
  } finally {
    wipe(keys[0].k);
  }
}

/**
 * Opens a grant meant for this identity: checks the owner's signature with the
 * owner's pinned card first, then decapsulates and opens the keys (a grant to
 * the owner themselves also with the account's own key). Returns them sorted
 * by generation (generation 0 always first: a grant without it is refused,
 * CryptoError 'format'); the caller owns the key bytes.
 */
export async function openGrant(member: ShareIdentity, text: string, place: GrantPlace, ownerCard: ShareCard): Promise<GenerationKey[]> {
  checkIdentity(member);
  checkPlace(place);
  checkCard(ownerCard, 'owner card');
  const grant = parseObject(text, MAX_GRANT_LENGTH, ['v', 'c', 'o', 'm', 'ct', 'w', 'sig'], 'grant');
  checkId(grant.c, 'calendar id of the grant');
  checkId(grant.o, 'owner id of the grant');
  checkId(grant.m, 'member id of the grant');
  const cipherText = bytesOf(grant.ct, KEM_CIPHERTEXT_LENGTH, 'ciphertext of the grant');
  if (typeof grant.w !== 'string') throw formatError('The grant holds no keys');
  const signature = bytesOf(grant.sig, SIGNATURE_LENGTH, 'signature of the grant');
  if (grant.c !== place.calendarId || grant.o !== place.ownerId || grant.m !== place.memberId) throw authError('The grant is for another calendar or person');
  if (ownerCard.userId !== place.ownerId) throw authError('The card is not the owner\'s');
  // The signature first: no ciphertext reaches the decapsulation (plain JavaScript, not constant-time) unless the
  // owner signed it, so nobody else can have it run on ciphertexts of their choosing (share-order.test.ts).
  await verifySignature(ownerCard, grantMessage(place, cipherText, grant.w), signature, 'grant');

  const { xwing } = await load();
  let sharedSecret: Uint8Array;
  try {
    sharedSecret = xwing.decapsulate(cipherText, member.kemSeed);
  } catch {
    throw authError('The grant cannot be opened with this identity');
  }
  let inner: unknown;
  let key: Bytes | undefined;
  try {
    key = await wrapKey(place, sharedSecret, member.ownKey);
    inner = await openJson(key, KIND.shareGrant, grantContext(place), grant.w);
  } finally {
    wipe(sharedSecret, key);
  }
  const body = checkObject(inner, ['v', 'c', 'o', 'keys'], 'grant');
  if (body.c !== place.calendarId || body.o !== place.ownerId) throw authError('The grant is for another calendar or person');
  const list = body.keys;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_GRANT_KEYS) throw formatError('The grant has no keys or too many');
  const keys: GenerationKey[] = [];
  try {
    for (const entry of list) {
      const item = checkObject(entry, ['g', 'k'], 'key of the grant', false);
      if (!isGeneration(item.g)) throw formatError('A key of the grant has no generation');
      keys.push({ g: item.g, k: bytesOf(item.k, KEY_LENGTH, 'key of the grant') });
    }
    keys.sort((a, b) => a.g - b.g);
    for (let i = 1; i < keys.length; i++) if (keys[i].g === keys[i - 1].g) throw formatError('A generation is in the grant twice');
    if (keys[0].g !== 0) throw formatError('The grant has no key of generation 0');
    return keys;
  } catch (error) {
    wipe(...keys.map((key) => key.k));
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Rosters

export interface RosterMember {
  /** User id. */
  u: string;
  /** `r` reads only, `w` reads and writes. */
  r: 'r' | 'w';
  /** Ed25519 public key, standard base64. */
  s: string;
  /** Hex SHA-256 of the ML-DSA-65 public key (`ShareCard.pqHash`). */
  q: string;
  /** `cardId` of the member's pinned card. */
  k: string;
}

export interface RosterFormer {
  u: string;
  s: string;
  q: string;
  /** The generation from which this person's writes no longer count. */
  g: number;
}

/** What a roster says (its body), without the version of the format. */
export interface Roster {
  /** Calendar id. */
  c: string;
  /** Owner's user id. */
  o: string;
  /** Version of the roster, one higher with every change. */
  n: number;
  /** The current key generation. */
  g: number;
  members: RosterMember[];
  former: RosterFormer[];
  /** When it was made, in ms. */
  at: number;
}

const HEX_ID = /^[0-9a-f]{64}$/;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function checkSigKey(value: unknown): void {
  bytesOf(value, SIG_PUBLIC_LENGTH, 'signing key in the roster');
}

function checkHash(value: unknown, what: string): asserts value is string {
  if (typeof value !== 'string' || !HEX_ID.test(value)) throw formatError(`A ${what} of the roster has no key hash`);
}

/** The roster in its normal form, or CryptoError('format'). */
function checkRoster(roster: Roster): Roster {
  if (typeof roster !== 'object' || roster === null) throw formatError('Not a roster');
  checkId(roster.c, 'calendar id of the roster');
  checkId(roster.o, 'owner id of the roster');
  if (!isCount(roster.n) || !isCount(roster.at)) throw formatError('The roster has no version or time');
  if (!isGeneration(roster.g)) throw formatError('The roster has no generation');
  if (!Array.isArray(roster.members) || roster.members.length > MAX_ROSTER_MEMBERS) throw formatError('The roster has no members or too many');
  if (!Array.isArray(roster.former) || roster.former.length > MAX_ROSTER_FORMER) throw formatError('The roster has too many former members');
  const seen = new Set<string>();
  const members = roster.members.map((entry): RosterMember => {
    const m = checkObject(entry, ['u', 'r', 's', 'q', 'k'], 'member of the roster', false);
    checkId(m.u, 'member id');
    // The owner signs as the owner, with the owner's card: never as a member of their own calendar.
    if (m.u === roster.o) throw formatError('The owner is listed as a member');
    if (seen.has(m.u)) throw formatError('A member is in the roster twice');
    seen.add(m.u);
    const role = m.r;
    if (role !== 'r' && role !== 'w') throw formatError('A member of the roster has no role');
    checkSigKey(m.s);
    checkHash(m.q, 'member');
    if (typeof m.k !== 'string' || !HEX_ID.test(m.k)) throw formatError('A member of the roster has no card id');
    return { u: m.u, r: role, s: m.s as string, q: m.q, k: m.k };
  });
  const former = roster.former.map((entry): RosterFormer => {
    const f = checkObject(entry, ['u', 's', 'q', 'g'], 'former member of the roster', false);
    checkId(f.u, 'former member id');
    if (f.u === roster.o) throw formatError('The owner is listed as a former member');
    checkSigKey(f.s);
    checkHash(f.q, 'former member');
    if (!isGeneration(f.g)) throw formatError('A former member of the roster has no generation');
    return { u: f.u, s: f.s as string, q: f.q, g: f.g };
  });
  return { c: roster.c, o: roster.o, n: roster.n, g: roster.g, members, former, at: roster.at };
}

function rosterMessage(projectId: string, body: Uint8Array): Bytes {
  return concat(utf8('cal/v1/share/roster'), field(projectId), u32(body.length), body);
}

/** The tag of the account's own on a roster it made: only its own devices can make or check it. */
async function rosterTag(ownKey: Uint8Array, message: Uint8Array): Promise<Bytes> {
  const raw = await hkdf(ownKey, 'cal/v1/share/own-roster', KEY_LENGTH);
  try {
    return await hmac(await hmacKey(raw), message);
  } finally {
    wipe(raw);
  }
}

/** A roster signed by the owner and tagged with the owner's own key, as text. `random` is for test vectors only (see `sign`). */
export async function makeRoster(owner: ShareIdentity, projectId: string, roster: Roster, random?: Uint8Array): Promise<string> {
  checkIdentity(owner);
  checkId(projectId, 'project id');
  const r = checkRoster(roster);
  const body = JSON.stringify({ v: VERSION, c: r.c, o: r.o, n: r.n, g: r.g, members: r.members, former: r.former, at: r.at });
  const message = rosterMessage(projectId, utf8(body));
  const signature = await sign(owner, message, random);
  const tag = await rosterTag(owner.ownKey, message);
  const text = JSON.stringify({ b: body, sig: toBase64(signature), own: toBase64(tag) });
  if (text.length > MAX_ROSTER_LENGTH) throw formatError('The roster is too long');
  return text;
}

export interface RosterExpectation {
  projectId: string;
  calendarId: string;
  ownerId: string;
  /** The owner's pinned card. */
  ownerCard: ShareCard;
  /** The highest roster version seen for this calendar: an older one is refused. */
  minVersion?: number;
  /** For a roster of the account's own calendar: its own key, whose tag the roster must carry as well. */
  ownKey?: Uint8Array;
}

/**
 * Reads a roster: checks the owner's signature with the pinned card first
 * (and, for the account's own calendar, its own tag), then that it is this
 * calendar's and this owner's, and not older than `minVersion`.
 */
export async function readRoster(text: string, expect: RosterExpectation): Promise<Roster> {
  checkId(expect?.projectId, 'project id');
  checkId(expect.calendarId, 'calendar id');
  checkId(expect.ownerId, 'owner id');
  checkCard(expect.ownerCard, 'owner card');
  if (expect.ownKey !== undefined && !isBytes(expect.ownKey, KEY_LENGTH)) throw formatError('Not the account\'s own key');
  const outer = parseObject(text, MAX_ROSTER_LENGTH, ['b', 'sig', 'own'], 'roster', false);
  if (typeof outer.b !== 'string') throw formatError('The roster is missing');
  const signature = bytesOf(outer.sig, SIGNATURE_LENGTH, 'signature of the roster');
  const tag = bytesOf(outer.own, TAG_LENGTH, 'tag of the roster');
  if (expect.ownerCard.userId !== expect.ownerId) throw authError('The card is not the owner\'s');
  const signed = utf8(outer.b);
  const message = rosterMessage(expect.projectId, signed);
  if (expect.ownKey !== undefined && !equalBytes(await rosterTag(expect.ownKey, message), tag)) throw authError('The roster was not made by this account');
  await verifySignature(expect.ownerCard, message, signature, 'roster');
  // What is read is the bytes that were signed, decoded again, not the text handed in: a text with an unpaired
  // surrogate encodes as one with U+FFFD in its place, so two different texts would share one signature.
  const body = parseObject(fromUtf8(signed), MAX_ROSTER_LENGTH, ['v', 'c', 'o', 'n', 'g', 'members', 'former', 'at'], 'roster');
  const roster = checkRoster(body as unknown as Roster);
  if (roster.c !== expect.calendarId || roster.o !== expect.ownerId) throw authError('The roster is for another calendar or owner');
  if (expect.minVersion !== undefined && roster.n < expect.minVersion) throw authError('The roster is older than one already seen');
  return roster;
}

/**
 * The keys of somebody whose signature may count: the Ed25519 key and the
 * ML-DSA key itself (the owner's, from the owner's card) or its hash (a
 * member's, from the roster; the value signed carries the key).
 */
export interface SignerKeys {
  sigPublic: Bytes;
  pqPublic?: Bytes;
  /** Hex SHA-256 of the ML-DSA key, when only that is known. */
  pqHash?: string;
}

/**
 * The keys whose signature makes a value of generation `generation` by
 * `authorId` count: the owner's (from the owner's card, and only from it); a
 * member's who may write; a former member's whose writes stopped counting
 * only after that generation. Empty when nobody of that id may have written
 * it.
 */
export function authorKeys(roster: Roster, ownerCard: ShareCard, authorId: string, generation: number): SignerKeys[] {
  // The owner's values verify with the owner's card alone: an entry of the roster under the owner's id never adds keys.
  if (authorId === roster.o) return ownerCard.userId === roster.o ? [{ sigPublic: ownerCard.sigPublic, pqPublic: ownerCard.pqPublic }] : [];
  const keys: SignerKeys[] = [];
  for (const m of roster.members) if (m.u === authorId && m.r === 'w') keys.push({ sigPublic: fromBase64(m.s), pqHash: m.q });
  for (const f of roster.former) if (f.u === authorId && f.g > generation) keys.push({ sigPublic: fromBase64(f.s), pqHash: f.q });
  return keys;
}

// ---------------------------------------------------------------------------
// Author signatures

/** What is signed: an object row (`item`), the calendar's own row (`meta`), or its reminder digest (`digest`). */
export type SignedValue = 'item' | 'meta' | 'digest';

export interface SignedPlace {
  projectId: string;
  calendarId: string;
  /** The key generation the value is sealed with. */
  generation: number;
  /** The row id: for `item` only. */
  rowId?: string;
  /** The author's user id, as the value names it (`a`; the owner's for `meta`). */
  authorId: string;
}

async function itemMessage(what: SignedValue, place: SignedPlace, content: string): Promise<Bytes> {
  if (what !== 'item' && what !== 'meta' && what !== 'digest') throw formatError('Unknown kind of signed value');
  checkId(place?.projectId, 'project id');
  checkId(place.calendarId, 'calendar id');
  checkGeneration(place.generation);
  if (typeof content !== 'string') throw formatError('The signed content must be text');
  const parts = [utf8(`cal/v1/share/${what}`), field(place.projectId), field(place.calendarId)];
  if (what === 'item') {
    checkId(place.rowId, 'row id');
    parts.push(field(place.rowId));
  } else if (place.rowId !== undefined) {
    throw formatError('Only an item names its row');
  }
  checkId(place.authorId, 'author id');
  parts.push(field(place.authorId), u32(place.generation), await sha256(utf8(content)));
  return concat(...parts);
}

/** The author's signature (standard base64) of a value written to a shared calendar. `random` is for test vectors only (see `sign`). */
export async function signItem(author: ShareIdentity, what: SignedValue, place: SignedPlace, content: string, random?: Uint8Array): Promise<string> {
  checkIdentity(author);
  return toBase64(await sign(author, await itemMessage(what, place, content), random));
}

/** The ML-DSA key a value carries for its author (standard base64): what `verifyItem` takes along with the roster's hash. */
export function signerKeyText(author: ShareIdentity): string {
  checkIdentity(author);
  return toBase64(author.pqPublic);
}

/**
 * Checks an author's signature. `keys` are the keys that count for the author
 * (`authorKeys`); one of them has to have made it, both halves. A key the
 * roster names by its hash is taken from `pqPublic`, the key the value
 * carries, only when it has that very hash. Throws CryptoError('auth')
 * otherwise, 'format' for a signature that is not one.
 */
export async function verifyItem(keys: SignerKeys | readonly SignerKeys[], what: SignedValue, place: SignedPlace, content: string, signature: string, pqPublic?: string): Promise<void> {
  const message = await itemMessage(what, place, content);
  const bytes = bytesOf(signature, SIGNATURE_LENGTH, 'signature');
  const carried = pqPublic === undefined ? undefined : bytesOf(pqPublic, PQ_PUBLIC_LENGTH, 'signing key of the value');
  const carriedHash = carried ? await pqHashOf(carried) : undefined;
  const list = Array.isArray(keys) ? (keys as readonly SignerKeys[]) : [keys as SignerKeys];
  for (const key of list) {
    if (!isBytes(key?.sigPublic, SIG_PUBLIC_LENGTH)) continue;
    const pq = key.pqPublic ?? (carried && key.pqHash === carriedHash ? carried : undefined);
    if (!isBytes(pq, PQ_PUBLIC_LENGTH)) continue;
    try {
      await verifySignature({ sigPublic: key.sigPublic, pqPublic: pq }, message, bytes, 'value');
      return;
    } catch {
      // Try the next key.
    }
  }
  throw authError('The value is not signed by someone who may write it');
}
