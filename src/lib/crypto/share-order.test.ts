// A grant reaches X-Wing's decapsulation only once both halves of the owner's
// signature on it hold. So nobody without the owner's keys (the server
// included) can make a device decapsulate a ciphertext of their choosing,
// which is what a timing attack on ML-KEM's decapsulation (plain JavaScript,
// not constant-time) would need: many chosen ciphertexts, each timed.
import { ed25519 } from '@noble/curves/ed25519.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { describe, expect, it, vi } from 'vitest';
import { concat, fromBase64, toBase64, utf8 } from './encoding';
import { CryptoError } from './errors';
import { importAccountKeys } from './keys';
import { deriveIdentity, generateCalendarKey, makeCard, makeGrant, openGrant, readCard, type GrantPlace, type ShareIdentity } from './share';

const calls = vi.hoisted(() => ({ decapsulate: 0 }));

vi.mock('@noble/post-quantum/hybrid.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@noble/post-quantum/hybrid.js')>();
  const xwing = real.ml_kem768_x25519;
  // The library's object, with decapsulation counted on its way through.
  const counted = {
    ...xwing,
    decapsulate: (cipherText: Uint8Array, secretKey: Uint8Array) => {
      calls.decapsulate++;
      return xwing.decapsulate(cipherText, secretKey);
    },
  };
  return { ...real, ml_kem768_x25519: counted };
});

const PROJECT = 'calendar';
const place: GrantPlace = { projectId: PROJECT, calendarId: '0f1e2d3c4b5a69788796a5b4c3d2e1f0', ownerId: '66f2a1b3c4d5e6f70812', memberId: '7a0b1c2d3e4f50617283' };

async function identity(n: number): Promise<ShareIdentity> {
  return deriveIdentity((await importAccountKeys(Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 0xff))).data);
}

const f = (bytes: Uint8Array) => concat(Uint8Array.of(bytes.length >>> 8, bytes.length & 0xff), bytes);

/** M' of a grant: the label of the pair, then the grant's own message (share.ts). */
function signedBytes(grant: { ct: string; w: string }): Uint8Array {
  return concat(
    utf8('cal/v1/share/ed25519+ml-dsa-65'),
    utf8('cal/v1/share/grant'),
    f(utf8(place.projectId)),
    f(utf8(place.calendarId)),
    f(utf8(place.ownerId)),
    f(utf8(place.memberId)),
    f(fromBase64(grant.ct)),
    f(utf8(grant.w)),
  );
}

describe('opening a grant', () => {
  it('decapsulates nothing before both halves of the owner\'s signature hold', async () => {
    const owner = await identity(1);
    const member = await identity(2);
    const stranger = await identity(3);
    const ownerCard = await readCard(await makeCard(owner, PROJECT, place.ownerId), PROJECT, place.ownerId);
    const memberCard = await readCard(await makeCard(member, PROJECT, place.memberId), PROJECT, place.memberId);
    const keys = [{ g: 0, k: generateCalendarKey() }];
    const good = await makeGrant(owner, place, memberCard, keys);
    const other = await makeGrant(owner, place, memberCard, keys);
    const a = JSON.parse(good) as { ct: string; w: string; sig: string };
    const b = JSON.parse(other) as { ct: string; w: string; sig: string };
    const sigA = fromBase64(a.sig);
    const sigB = fromBase64(b.sig);
    const context = utf8('cal/v1/share');
    const strangerEd = ed25519.sign(signedBytes(a), stranger.sigSecret);
    const strangerPq = ml_dsa65.sign(signedBytes(a), stranger.pqSecret, { context });
    const forged = [
      // All of it the stranger's (the server, say), in the owner's name.
      await makeGrant(stranger, place, memberCard, keys),
      // The owner's signature with another ciphertext, or other sealed keys, in its place.
      JSON.stringify({ ...a, ct: b.ct }),
      JSON.stringify({ ...a, w: b.w }),
      // Two halves of the owner's, each of another grant.
      JSON.stringify({ ...a, sig: toBase64(concat(sigA.subarray(0, 64), sigB.subarray(64))) }),
      // One half the owner's over exactly these bytes, the other the stranger's over them too (one algorithm broken).
      JSON.stringify({ ...a, sig: toBase64(concat(sigA.subarray(0, 64), strangerPq)) }),
      JSON.stringify({ ...a, sig: toBase64(concat(strangerEd, sigA.subarray(64))) }),
    ];
    for (const text of forged) {
      const error = await openGrant(member, text, place, ownerCard).then(
        () => null,
        (err: unknown) => err,
      );
      expect(error).toBeInstanceOf(CryptoError);
      expect((error as CryptoError).code).toBe('auth');
    }
    expect(calls.decapsulate).toBe(0);
    const opened = await openGrant(member, good, place, ownerCard);
    expect(opened.map(({ g, k }) => [g, toBase64(k)])).toEqual([[0, toBase64(keys[0].k)]]);
    expect(calls.decapsulate).toBe(1);
  });
});
