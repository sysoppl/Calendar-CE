// How the CalDAV client signs in: HTTP Basic (RFC 7617) and Digest (RFC 7616,
// with the RFC 2617 and RFC 2069 forms servers still send).
//
// What a server wants is learned from its answers 401 (`WWW-Authenticate`,
// which the proxy relays as `X-Dav-WWW-Authenticate`) and kept for as long as
// the page runs (`memory`): per account, origin and user name, and within that
// per realm (the protection space, RFC 9110 §11.5), with the parts of the
// origin where each realm got a 2xx. An account keeps "Digest" for good
// (`Account.davAuth`). The rules:
//
// * Of several challenges the strongest one the app can answer is taken:
//   Digest with SHA-512-256, SHA-256, MD5 (each with qop=auth, then the
//   legacy form without qop), then Basic.
// * Nothing known: over https the first request carries Basic, as the app
//   always did (one round trip for every server that takes it). Over plain
//   http a request goes without credentials first (unless it lies below a
//   part of the origin that took Basic), so that a Digest server on the LAN
//   whose challenge the app can read never gets the password in clear. The
//   password goes as Basic only in answer to a 401 whose challenge offers
//   Basic and no Digest the app can answer, or to a 401 without a challenge
//   at all (a server that sends none, or a header the browser does not let
//   the app read: then a Digest server gets one Basic try while nothing is
//   known about it). Any other answer to a request without credentials is
//   that request's answer: a server that lets anybody read over plain http
//   is read without the password.
// * A scheme counts as learned only from a 2xx answer to a request that
//   carried it, and only then is the part of the origin noted ('/dav.php'
//   and '/dav.php/' cover what lies below them, only '/' the whole origin);
//   later requests there carry it at once. A 401's Digest challenge is
//   remembered too, to sign the next request at once.
// * Over plain http a challenge that offers only Basic is refused
//   (`DavAuthRefused`, 'downgrade') for an account known to take Digest, for
//   a realm that took Digest, and wherever on the origin a realm took Digest
//   unless Basic got through there before (another app under its own path):
//   a man in the middle does not get the password that way. Over https it is
//   taken (TLS protects the password, as for every https account); once that
//   Basic request gets through, an account added with an https address and
//   not led there from http forgets Digest, and so does the page.
// * A challenge that is there but cannot be read (malformed, too long) is
//   'unsupported', never a reason to send Basic. A 401 without a readable
//   challenge for an account known to take Digest is 'unreadable'.
// * After Basic was sent and turned down, a 401 is a wrong password whatever
//   else the server offers (except Digest, which https servers get Basic
//   first for). 'unsupported' is only for a request that carried no
//   credentials the server takes.
// * Bounded: per address (each redirect is one), one more try after a fresh
//   challenge and one after `stale=true`. A 401 to a Digest answer made for a
//   challenge of the same request is a wrong password.
// * The password, HA1 and whole Authorization values are never logged or
//   stored; the session HA1 of the -sess algorithms is made again for every
//   request from what is in memory.
import { t } from '@/i18n';
import { DavHttpError } from './transport';

export type DavAuthScheme = 'basic' | 'digest';
export type DigestAlgorithm = 'MD5' | 'SHA-256' | 'SHA-512-256';

export interface DavCredentials {
  username: string;
  password: string;
}

/**
 * A `WWW-Authenticate` value longer than this is not read: the server decides
 * its length, and a real one (a few challenges) is far below it.
 */
export const MAX_CHALLENGE_LENGTH = 8192;
const MAX_CHALLENGES = 16;
const MAX_PARAMS = 32;
const MAX_VALUE_LENGTH = 1024;

/** One challenge of `WWW-Authenticate` (RFC 9110 §11.6.1): the scheme and parameter names in lower case. */
export interface Challenge {
  scheme: string;
  params: Map<string, string>;
  token68?: string;
}

/** tchar of RFC 9110 §5.6.2. */
const TCHAR = new Uint8Array(128);
for (const c of "!#$%&'*+-.^_`|~0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ") TCHAR[c.charCodeAt(0)] = 1;
/** token68 of RFC 9110 §11.2, without the trailing '='. */
const T68 = new Uint8Array(128);
for (const c of '-._~+/0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ') T68[c.charCodeAt(0)] = 1;

const isTchar = (c: number) => c < 128 && TCHAR[c] === 1;
const isT68 = (c: number) => c < 128 && T68[c] === 1;
/** What a quoted-string may hold, directly or after a backslash: HTAB, SP, VCHAR, obs-text. */
const isQuotable = (c: number) => c === 9 || (c >= 0x20 && c !== 0x7f);

/** The challenges read from a header, and whether all of it read right. */
export interface ReadChallenges {
  challenges: Challenge[];
  /** False when the header is too long, or a challenge in it did not read right: what was read is not all the server offers. */
  complete: boolean;
}

/** The challenges of a `WWW-Authenticate` value (see `readChallenges`). */
export function parseChallenges(header: string | null | undefined): Challenge[] {
  return readChallenges(header).challenges;
}

/**
 * The challenges of a `WWW-Authenticate` value, several header lines joined
 * with commas as fetch() and the native layers do. One pass, every character
 * read at most twice, values and counts bounded: a hostile server can neither
 * stall the parser nor make it hold much. A challenge that does not read
 * right ends the list (what came before it stands, `complete` is false); so
 * does a parameter named twice, which leaves it open which one counts.
 */
export function readChallenges(header: string | null | undefined): ReadChallenges {
  const out: Challenge[] = [];
  if (!header) return { challenges: out, complete: true };
  if (header.length > MAX_CHALLENGE_LENGTH) return { challenges: out, complete: false };
  let complete = false;
  const s = header;
  const n = s.length;
  let i = 0;
  const spaces = () => {
    const from = i;
    while (i < n && (s[i] === ' ' || s[i] === '\t')) i++;
    return i - from;
  };
  const separators = () => {
    while (i < n && (s[i] === ',' || s[i] === ' ' || s[i] === '\t')) i++;
  };
  const token = () => {
    const from = i;
    while (i < n && isTchar(s.charCodeAt(i))) i++;
    return s.slice(from, i);
  };
  const quoted = (): string | null => {
    i++;
    const parts: string[] = [];
    let from = i;
    let length = 0;
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 0x22) {
        parts.push(s.slice(from, i));
        i++;
        return parts.join('');
      }
      if (c === 0x5c) {
        if (i + 1 >= n || !isQuotable(s.charCodeAt(i + 1))) return null;
        parts.push(s.slice(from, i));
        from = i + 1;
        i += 2;
      } else if (!isQuotable(c)) {
        return null;
      } else {
        i++;
      }
      if (++length > MAX_VALUE_LENGTH) return null;
    }
    return null;
  };

  outer: while (out.length < MAX_CHALLENGES) {
    separators();
    if (i >= n) {
      complete = true;
      break;
    }
    const scheme = token();
    if (!scheme) break;
    const challenge: Challenge = { scheme: scheme.toLowerCase(), params: new Map() };
    const gap = spaces();
    if (i >= n || s[i] === ',') {
      out.push(challenge);
      continue;
    }
    if (!gap) break;
    // token68 ("Negotiate abc==") or the first auth-param ("realm=...").
    const start = i;
    while (i < n && isT68(s.charCodeAt(i))) i++;
    const run = i - start;
    while (i < n && s[i] === '=') i++;
    const end = i;
    spaces();
    if (run > 0 && (i >= n || s[i] === ',')) {
      challenge.token68 = s.slice(start, end);
      out.push(challenge);
      continue;
    }
    i = start;
    for (;;) {
      const name = token().toLowerCase();
      spaces();
      if (!name || s[i] !== '=') break outer;
      i++;
      spaces();
      const value = s[i] === '"' ? quoted() : token() || null;
      if (value === null || value.length > MAX_VALUE_LENGTH) break outer;
      if (challenge.params.has(name) || challenge.params.size >= MAX_PARAMS) break outer;
      challenge.params.set(name, value);
      spaces();
      if (i >= n) {
        out.push(challenge);
        complete = true;
        break outer;
      }
      if (s[i] !== ',') break outer;
      separators();
      if (i >= n) {
        out.push(challenge);
        complete = true;
        break outer;
      }
      // Another parameter of this challenge ("name=") or the next challenge ("Scheme ...").
      const mark = i;
      const next = token();
      spaces();
      const param = next !== '' && s[i] === '=' && !(i + 1 < n && s[i + 1] === '=');
      i = mark;
      if (!param) {
        out.push(challenge);
        continue outer;
      }
    }
  }
  if (!complete && out.length >= MAX_CHALLENGES) {
    // Stopped at the count: complete only when nothing but separators is left.
    separators();
    complete = i >= n;
  }
  return { challenges: out, complete };
}

/** A Digest challenge the app can answer. */
export interface DigestChallenge {
  realm: string;
  nonce: string;
  opaque?: string;
  algorithm: DigestAlgorithm;
  /** The -sess variant: HA1 takes the nonce and client nonce in. */
  sess: boolean;
  /** Absent: the RFC 2069 form, without qop, nc and cnonce. */
  qop?: 'auth';
  stale: boolean;
  /** charset=UTF-8: user name and password in Unicode NFC before they are hashed. */
  utf8: boolean;
  userhash: boolean;
}

/** Algorithm names (lower case) and whether they are -sess. A Map: a name such as "constructor" finds nothing. */
const ALGORITHMS = new Map<string, [DigestAlgorithm, boolean]>([
  ['md5', ['MD5', false]],
  ['md5-sess', ['MD5', true]],
  ['sha-256', ['SHA-256', false]],
  ['sha-256-sess', ['SHA-256', true]],
  ['sha-512-256', ['SHA-512-256', false]],
  ['sha-512-256-sess', ['SHA-512-256', true]],
]);

const STRENGTH = new Map<DigestAlgorithm, number>([
  ['MD5', 1],
  ['SHA-256', 2],
  ['SHA-512-256', 3],
]);

/**
 * A value the native layers could not hand over unchanged: U+FFFD, as such or
 * as its UTF-8 bytes one character per byte, is what OkHttp puts where a
 * header had bytes that are not UTF-8. Answering it would hash other bytes
 * than the server's.
 */
const MANGLED = /\uFFFD|\u00EF\u00BF\u00BD/;

/**
 * `challenge` as a Digest challenge the app can answer, or undefined: another
 * scheme, no nonce or realm, an unknown algorithm, a qop list without `auth`
 * (auth-int alone: the body would have to be hashed as the server receives
 * it, which the transports do not guarantee), a -sess algorithm without qop
 * (it needs a client nonce, which only comes with qop), or a realm, nonce or
 * opaque value that did not come through unchanged (`MANGLED`).
 */
export function digestChallenge(challenge: Challenge): DigestChallenge | undefined {
  if (challenge.scheme !== 'digest') return undefined;
  const p = challenge.params;
  const realm = p.get('realm');
  const nonce = p.get('nonce');
  const opaque = p.get('opaque');
  if (realm === undefined || !nonce) return undefined;
  if (MANGLED.test(realm) || MANGLED.test(nonce) || (opaque !== undefined && MANGLED.test(opaque))) return undefined;
  const algorithm = ALGORITHMS.get((p.get('algorithm') ?? 'MD5').toLowerCase());
  if (!algorithm) return undefined;
  const qopList = p.get('qop');
  let qop: 'auth' | undefined;
  if (qopList !== undefined) {
    if (!qopList.split(',').some((q) => q.trim().toLowerCase() === 'auth')) return undefined;
    qop = 'auth';
  } else if (algorithm[1]) {
    return undefined;
  }
  return {
    realm,
    nonce,
    opaque,
    algorithm: algorithm[0],
    sess: algorithm[1],
    qop,
    stale: p.get('stale')?.toLowerCase() === 'true',
    utf8: p.get('charset')?.toLowerCase() === 'utf-8',
    userhash: p.get('userhash')?.toLowerCase() === 'true',
  };
}

export type AuthChoice = { scheme: 'digest'; challenge: DigestChallenge } | { scheme: 'basic'; realm: string };

/**
 * What to answer `challenges` with: the strongest Digest challenge the app
 * can answer, else Basic, else undefined (nothing it can answer, or nothing at
 * all). Basic only when the header read right to its end (`complete`) and no
 * Digest challenge in it lost bytes on the way (`MANGLED`): what did not read
 * might have been a Digest challenge, and the password must not go as Basic
 * to such a server.
 */
export function chooseAuth(challenges: Challenge[], complete = true): AuthChoice | undefined {
  let best: DigestChallenge | undefined;
  let bestScore = 0;
  for (const c of challenges) {
    if (c.scheme === 'digest' && [...c.params.values()].some((v) => MANGLED.test(v))) complete = false;
    const digest = digestChallenge(c);
    if (!digest) continue;
    const score = (STRENGTH.get(digest.algorithm) ?? 0) * 2 + (digest.qop ? 1 : 0);
    if (score > bestScore) {
      best = digest;
      bestScore = score;
    }
  }
  if (best) return { scheme: 'digest', challenge: best };
  const basic = challenges.find((c) => c.scheme === 'basic');
  if (basic && complete) return { scheme: 'basic', realm: basic.params.get('realm') ?? '' };
  return undefined;
}

/**
 * Why a sign-in was not tried: the server asks for a way the app does not
 * use ('unsupported'), for Basic over plain http where Digest was known
 * ('downgrade'), or for a password without a challenge the app can read, for
 * an account known to take Digest ('unreadable').
 */
export type DavAuthRefusal = 'unsupported' | 'downgrade' | 'unreadable';

/** The server asks for a way of signing in the app does not use, or will not use. Not a wrong password. */
export class DavAuthRefused extends DavHttpError {
  readonly reason: DavAuthRefusal;
  constructor(reason: DavAuthRefusal, host: string, body = '') {
    super(401, t(`dav.auth.${reason}`, { host }), body);
    this.name = 'DavAuthRefused';
    this.reason = reason;
  }
}

// ---------------------------------------------------------------------------
// Hashing

type Hash = (data: Uint8Array) => Uint8Array;
let hashes: Promise<Record<DigestAlgorithm, Hash>> | undefined;

/** The hash functions, loaded with the first Digest server (`@noble/hashes`: MD5 is not in Web Crypto, and Web Crypto is not there on a plain-http page). */
function loadHashes(): Promise<Record<DigestAlgorithm, Hash>> {
  hashes ??= Promise.all([import('@noble/hashes/legacy.js'), import('@noble/hashes/sha2.js')]).then(
    ([legacy, sha2]) => ({ MD5: legacy.md5, 'SHA-256': sha2.sha256, 'SHA-512-256': sha2.sha512_256 }),
    (error: unknown) => {
      // A failed download (offline) is tried again next time.
      hashes = undefined;
      throw error;
    },
  );
  return hashes;
}

const encoder = new TextEncoder();

/**
 * A header value as bytes. fetch() hands over one character per byte; a
 * value with characters above U+00FF was decoded by someone, as UTF-8.
 */
function headerBytes(value: string): Uint8Array {
  if (/[^\u0000-ÿ]/.test(value)) return encoder.encode(value);
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i);
  return out;
}

/** Bytes as a header value carries them: one character per byte, as fetch() wants them. */
function byteString(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += String.fromCharCode(b);
  return out;
}

function hex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/** The parts joined with ':', as the hashes of RFC 7616 §3.4 take them. */
function joined(parts: (string | Uint8Array)[]): Uint8Array {
  const chunks = parts.map((p) => (typeof p === 'string' ? headerBytes(p) : p));
  const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, chunks.length - 1));
  let at = 0;
  chunks.forEach((c, i) => {
    if (i) out[at++] = 0x3a;
    out.set(c, at);
    at += c.length;
  });
  return out;
}

/** A quoted-string (RFC 9110 §5.6.4); null when `value` has a character none can carry. */
function quote(value: string): string | null {
  if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(value)) return null;
  return `"${value.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/** RFC 8187 ext-value of UTF-8 bytes, for `username*`. */
function extValue(bytes: Uint8Array): string {
  let out = "UTF-8''";
  for (const b of bytes) {
    const c = String.fromCharCode(b);
    out += /[A-Za-z0-9!#$&+\-.^_`|~]/.test(c) ? c : `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

export interface DigestInput {
  credentials: DavCredentials;
  method: string;
  /** The request target as sent: path and query of the request's URL. */
  uri: string;
  challenge: DigestChallenge;
  /** Counted per nonce, from 1. */
  nc: number;
  cnonce: string;
}

/** The Authorization value answering `challenge` (RFC 7616 §3.4). */
export async function digestAuthorization({ credentials, method, uri, challenge: c, nc, cnonce }: DigestInput): Promise<string> {
  const hash = (await loadHashes())[c.algorithm];
  const H = (...parts: (string | Uint8Array)[]) => hex(hash(joined(parts)));
  // charset=UTF-8 asks for both in NFC (RFC 7616 §4); without it they go as typed, as Basic sends them.
  const user = encoder.encode(c.utf8 ? credentials.username.normalize('NFC') : credentials.username);
  const password = encoder.encode(c.utf8 ? credentials.password.normalize('NFC') : credentials.password);
  const realm = headerBytes(c.realm);
  let ha1 = H(user, realm, password);
  if (c.sess) ha1 = H(ha1, c.nonce, cnonce);
  const ha2 = H(method, uri);
  const count = nc.toString(16).padStart(8, '0');
  const response = c.qop ? H(ha1, c.nonce, count, cnonce, c.qop, ha2) : H(ha1, c.nonce, ha2);

  const parts: string[] = [];
  const name = c.userhash ? quote(H(user, realm)) : quote(byteString(user));
  // A name with a control character in it cannot be quoted; it goes as RFC 8187 text.
  parts.push(name !== null ? `username=${name}` : `username*=${extValue(user)}`);
  parts.push(`realm=${quote(c.realm)}`, `nonce=${quote(c.nonce)}`, `uri=${quote(uri)}`);
  parts.push(`algorithm=${c.algorithm}${c.sess ? '-sess' : ''}`, `response="${response}"`);
  if (c.opaque !== undefined) parts.push(`opaque=${quote(c.opaque)}`);
  if (c.qop) parts.push(`qop=${c.qop}`, `nc=${count}`, `cnonce="${cnonce}"`);
  if (c.userhash) parts.push('userhash=true');
  return `Digest ${parts.join(', ')}`;
}

export function basicAuth(username: string, password: string): string {
  return `Basic ${btoa(byteString(encoder.encode(`${username}:${password}`)))}`;
}

/** 16 bytes from the system's CSPRNG, in hex. */
function newCnonce(): string {
  return hex(crypto.getRandomValues(new Uint8Array(16)));
}

/** The request target of `url` as an HTTP/1.1 request line carries it. */
export function requestTarget(url: string): string {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
}

// ---------------------------------------------------------------------------
// What is known about a server

interface RealmState {
  /** How a request in this realm got a 2xx answer; unset until one did. */
  scheme?: DavAuthScheme;
  /** The realm's last Digest challenge (answered with success or not yet), its nonce count and (-sess) its client nonce. */
  digest?: { challenge: DigestChallenge; nc: number; cnonce?: string };
}

/** What one origin said to one user name of one account. */
interface Server {
  /** Per realm: each is a protection space of its own, with its own nonce. */
  realms: Map<string, RealmState>;
  /**
   * Where a request got a 2xx answer, and in which realm: prefixes ending
   * in '/' (`directory`). Only a 2xx notes one; a challenge never does.
   */
  paths: Map<string, string>;
}

/** Servers at most; the oldest is forgotten first. Realms and directories per server, likewise. */
const MEMORY_LIMIT = 64;
const REALM_LIMIT = 8;
const PATH_LIMIT = 32;

/**
 * Per account, origin and user name, for as long as the page (or the app's
 * web view) runs: no secret in it, only what the server said (realms,
 * nonces) and the counters. Clients are made for every operation, so they
 * share this; two accounts never do (two servers on one origin, an account
 * removed and added again).
 */
const memory = new Map<string, Server>();

function memoryKey(account: string, url: string, username: string): string {
  return `${account}\u0000${new URL(url).origin}\u0000${username}`;
}

/** Puts `key` last (newest), dropping the oldest entries past `limit`. */
function touch<V>(map: Map<string, V>, key: string, value: V, limit: number): V {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value as string);
  return value;
}

function serverFor(key: string): Server {
  return touch(memory, key, memory.get(key) ?? { realms: new Map(), paths: new Map() }, MEMORY_LIMIT);
}

/**
 * `realm`'s state, made newest. Past the limit a realm nothing got through
 * with goes first, so that challenges with made-up realms cannot push out
 * one that took Digest.
 */
function realmState(server: Server, realm: string): RealmState {
  const state = server.realms.get(realm) ?? {};
  server.realms.delete(realm);
  server.realms.set(realm, state);
  while (server.realms.size > REALM_LIMIT) {
    let gone: string | undefined;
    for (const [name, other] of server.realms) {
      if (!other.scheme) {
        gone = name;
        break;
      }
    }
    server.realms.delete(gone ?? (server.realms.keys().next().value as string));
  }
  return state;
}

/**
 * `path` with the %XX escapes of unreserved characters decoded and the others
 * in upper case (RFC 3986 §6.2.2), so that two spellings of one path compare
 * equal. Nothing else changes: a path is case-sensitive.
 */
export function normalPath(path: string): string {
  return path.replace(/%[0-9A-Fa-f]{2}/g, (escape) => {
    const c = String.fromCharCode(parseInt(escape.slice(1), 16));
    return /[A-Za-z0-9\-._~]/.test(c) ? c : escape.toUpperCase();
  });
}

/**
 * The part of its origin `url` stands for, as a prefix ending in '/': a
 * collection ('/dav/') covers itself and what lies below it, so does a last
 * segment without a slash ('/dav.php' as '/dav.php/'), and only the root
 * ('/') the whole origin. Prefixes ending in '/' compare on whole segments:
 * '/dav/' does not cover '/dav2/'.
 */
export function directory(url: string): string {
  const path = normalPath(new URL(url).pathname);
  return path.endsWith('/') ? path : `${path}/`;
}

/** The noted prefix that covers `dir` and is longest, with its realm. */
function covering(server: Server, dir: string): { at?: string; realm?: string } {
  let at: string | undefined;
  for (const prefix of server.paths.keys()) if (dir.startsWith(prefix) && (at === undefined || prefix.length > at.length)) at = prefix;
  return { at, realm: at === undefined ? undefined : server.paths.get(at) };
}

/**
 * Notes that a request at `url` got through in `realm`: the part of the
 * origin it stands for, or (already covered for that realm) the prefix that
 * covers it, made newest. Objects below a collection thus add nothing.
 */
function noteRealm(server: Server, url: string, realm: string): void {
  const dir = directory(url);
  const { at, realm: there } = covering(server, dir);
  touch(server.paths, at !== undefined && there === realm ? at : dir, realm, PATH_LIMIT);
}

/**
 * The realm `url` belongs to, as far as known: the one of the longest noted
 * prefix that covers it (`matched`), else the only realm the server has shown.
 */
function realmOf(server: Server, url: string): { realm?: string; matched: boolean } {
  const { at, realm } = covering(server, directory(url));
  if (at !== undefined) return { realm, matched: true };
  if (server.realms.size === 1) return { realm: server.realms.keys().next().value as string, matched: false };
  return { matched: false };
}

/**
 * Forgets what was learned about servers: all of it, or what one account
 * learned (removed: one added again starts afresh).
 */
export function forgetDavAuth(scope?: { account: string }): void {
  if (!scope) {
    memory.clear();
    return;
  }
  const prefix = `${scope.account}\u0000`;
  for (const key of [...memory.keys()]) if (key.startsWith(prefix)) memory.delete(key);
}

/** What one try of a request carried. */
export interface AuthAttempt {
  kind: 'none' | 'basic' | 'digest';
  header?: string;
  /** Made for a challenge this very request (at this address) got, not for one remembered. */
  fresh: boolean;
  /** The realm the credentials were sent for, when known. */
  realm?: string;
}

/** One address's tries beyond the first: one for a fresh challenge, one for a stale nonce. */
export interface AuthBudget {
  fresh: boolean;
  stale: boolean;
}

export interface DavAuthOptions {
  /** The account is known to sign in with Digest (`Account.davAuth`): Basic is never sent first, nor over plain http. */
  auth?: 'digest';
  /** The account the client signs in for: what is learned is kept per account (none: shared by such clients). */
  account?: string;
  /**
   * The address the account was added with (`Account.serverUrl`). Only for an
   * https one may a Basic 2xx make the account forget Digest: an http account
   * keeps it until it is removed.
   */
  accountUrl?: string;
  /**
   * Told what the account's sign-in turned out to be: 'digest' when a request
   * first got a 2xx answer with Digest; 'basic' when one did with Basic
   * although the account was known to take Digest (an https server that
   * moved to Basic), so that the account forgets Digest.
   */
  onAuth?: (scheme: DavAuthScheme) => void;
  /**
   * The request target the transport puts on the request line for a URL
   * (`Transport.requestTarget`); without it, the path and query as the
   * browser's URL has them.
   */
  requestTarget?: (url: string) => Promise<string>;
}

const NONE: AuthAttempt = { kind: 'none', fresh: false };

/** The sign-in side of one CalDAV client. */
export class DavAuth {
  private digestOnly: boolean;

  constructor(
    private readonly credentials: DavCredentials,
    private readonly options: DavAuthOptions = {},
  ) {
    this.digestOnly = options.auth === 'digest';
  }

  /** Whether the account takes Digest: it says so, or a request got through with it (and none with Basic since). */
  get digest(): boolean {
    return this.digestOnly;
  }

  private server(url: string): Server {
    return serverFor(memoryKey(this.options.account ?? '', url, this.credentials.username));
  }

  /**
   * What the first try at `url` carries. `carried`: what the try a redirect
   * led here from carried; the new address gets the same (Basic as before,
   * Digest signed for it in the same realm).
   */
  async first(method: string, url: string, carried?: AuthAttempt): Promise<AuthAttempt> {
    const server = this.server(url);
    if (carried?.kind === 'basic') return this.basic(false, carried.realm);
    if (carried?.kind === 'digest') {
      // Signed again for the same realm on this origin; anywhere else (an http
      // address moved to https) nothing: after Digest never Basic unasked.
      const same = carried.realm === undefined ? undefined : server.realms.get(carried.realm);
      return same?.digest ? this.signDigest(same, carried.realm!, method, url, false) : NONE;
    }
    const { realm, matched } = realmOf(server, url);
    const state = realm === undefined ? undefined : server.realms.get(realm);
    // A Digest answer gives nothing away: sent ahead also for a realm only guessed.
    if (state?.digest) return this.signDigest(state, realm!, method, url, false);
    if (this.digestOnly || state?.scheme === 'digest') return NONE;
    if (new URL(url).protocol === 'https:') return this.basic(false, state?.scheme === 'basic' ? realm : undefined);
    // Plain http: Basic ahead only below a directory where the realm took it.
    if (state?.scheme === 'basic' && matched) return this.basic(false, realm);
    return NONE;
  }

  /**
   * The next try after a 401 that carried `authenticate`, or null when the
   * password is wrong (the caller words that). Throws `DavAuthRefused` when
   * no try is made for another reason.
   */
  async after401(previous: AuthAttempt, method: string, url: string, authenticate: string | undefined, budget: AuthBudget, body = ''): Promise<AuthAttempt | null> {
    const server = this.server(url);
    const host = new URL(url).host;
    const { challenges, complete } = readChallenges(authenticate);
    const choice = chooseAuth(challenges, complete);

    // A Digest answer made for this address's own challenge: a wrong password, unless only the nonce aged.
    if (previous.kind === 'digest' && previous.fresh) {
      if (choice?.scheme !== 'digest' || !choice.challenge.stale || budget.stale) return null;
      budget.stale = true;
      return this.answer(server, choice.challenge, method, url);
    }
    // Basic turned down: a wrong password, as always, whatever else is offered;
    // only Digest is tried (https sends Basic before it knows).
    if (previous.kind === 'basic') {
      if (choice?.scheme !== 'digest' || budget.fresh) return null;
      budget.fresh = true;
      return this.answer(server, choice.challenge, method, url);
    }

    // Nothing sent yet, or a Digest answer for a nonce remembered from before.
    if (!authenticate?.trim()) {
      // No challenge (none sent, or one the browser hides): Basic once, as before Digest, where Digest is not known.
      if (previous.kind === 'none' && !budget.fresh && !this.digestKnown(server, url)) {
        budget.fresh = true;
        return this.basic(true, '');
      }
      throw new DavAuthRefused('unreadable', host, body);
    }
    if (!choice) throw new DavAuthRefused('unsupported', host, body);
    if (choice.scheme === 'digest') {
      if (choice.challenge.stale && previous.kind === 'digest' && !budget.stale) {
        budget.stale = true;
      } else {
        if (budget.fresh) return null;
        budget.fresh = true;
      }
      return this.answer(server, choice.challenge, method, url);
    }
    if (budget.fresh) return null;
    // Basic only. Over plain http not where Digest is known: that is what a man in the middle would ask for.
    if (new URL(url).protocol !== 'https:' && (this.digestOnly || this.digestTaken(server, url, choice.realm))) {
      throw new DavAuthRefused('downgrade', host, body);
    }
    budget.fresh = true;
    return this.basic(true, choice.realm);
  }

  /**
   * A request that carried `attempt` got a 2xx answer at `url`: only that
   * counts as the server taking it. `from`: the address the request was made
   * for, before any redirect.
   */
  succeeded(attempt: AuthAttempt, url: string, from = url): void {
    if (attempt.kind === 'none' || attempt.realm === undefined) return;
    const server = this.server(url);
    noteRealm(server, url, attempt.realm);
    const state = realmState(server, attempt.realm);
    if (attempt.kind === 'basic') {
      state.scheme = 'basic';
      state.digest = undefined;
      if (this.digestOnly && this.mayForgetDigest(url, from)) {
        // An https server that moved from Digest to Basic. The account and the page forget Digest.
        this.digestOnly = false;
        for (const [name, other] of server.realms) if (other.scheme === 'digest') server.realms.delete(name);
        this.options.onAuth?.('basic');
      }
      return;
    }
    state.scheme = 'digest';
    if (!this.digestOnly) {
      this.digestOnly = true;
      this.options.onAuth?.('digest');
    }
  }

  /**
   * Whether a Basic 2xx at `url` may make an account known to take Digest
   * forget it: an account added with an https address, at an https address
   * the request did not reach through a redirect from http. Otherwise whoever
   * answered the http request could lead it to another https app on the same
   * host that takes the password as Basic, and after a restart ask for Basic
   * over http.
   */
  private mayForgetDigest(url: string, from: string): boolean {
    const https = (address: string | undefined) => {
      try {
        return !!address && new URL(address).protocol === 'https:';
      } catch {
        return false;
      }
    };
    return https(this.options.accountUrl) && https(from) && https(url);
  }

  /**
   * Whether Basic at `url` would take the place of Digest, as far as this
   * account's memory of the origin goes: the challenge names a realm that
   * took Digest, or any realm took Digest and `url` is not below a prefix
   * where Basic got through (a 2xx). What only a challenge said never counts.
   */
  private digestTaken(server: Server, url: string, realm?: string): boolean {
    if (realm !== undefined && server.realms.get(realm)?.scheme === 'digest') return true;
    if (![...server.realms.values()].some((state) => state.scheme === 'digest')) return false;
    const here = realmOf(server, url);
    return !(here.matched && here.realm !== undefined && server.realms.get(here.realm)?.scheme === 'basic');
  }

  /** Whether `url` is known to want Digest: the account says so, a realm took it (`digestTaken`), or its realm offered it. */
  private digestKnown(server: Server, url: string): boolean {
    if (this.digestOnly || this.digestTaken(server, url)) return true;
    const { realm } = realmOf(server, url);
    return realm !== undefined && !!server.realms.get(realm)?.digest;
  }

  /** Answers `challenge`, remembering it for its realm (where `url` belongs is noted only once a request gets through). */
  private answer(server: Server, challenge: DigestChallenge, method: string, url: string): Promise<AuthAttempt> {
    const state = realmState(server, challenge.realm);
    const known = state.digest;
    if (known && known.challenge.nonce === challenge.nonce && known.challenge.algorithm === challenge.algorithm && known.challenge.sess === challenge.sess) {
      // The same nonce again: its count goes on (a server that checks it would see a replay) and -sess keeps its client nonce.
      known.challenge = challenge;
    } else {
      state.digest = { challenge, nc: 0, cnonce: challenge.sess ? newCnonce() : undefined };
    }
    return this.signDigest(state, challenge.realm, method, url, true);
  }

  private basic(fresh: boolean, realm: string | undefined): AuthAttempt {
    return { kind: 'basic', header: basicAuth(this.credentials.username, this.credentials.password), fresh, realm };
  }

  private async signDigest(state: RealmState, realm: string, method: string, url: string, fresh: boolean): Promise<AuthAttempt> {
    const digest = state.digest!;
    // Counted before anything is awaited: requests running side by side get numbers of their own.
    const nc = ++digest.nc;
    const { challenge } = digest;
    const cnonce = digest.cnonce ?? newCnonce();
    const uri = this.options.requestTarget ? await this.options.requestTarget(url) : requestTarget(url);
    const header = await digestAuthorization({ credentials: this.credentials, method, uri, challenge, nc, cnonce });
    return { kind: 'digest', header, fresh, realm };
  }
}
