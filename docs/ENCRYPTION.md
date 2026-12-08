# End-to-end encryption in the hosted edition (protocol v1)

The [hosted edition](https://calendar.patryk.pro) of Calendar CE syncs your calendars through a cloud that stores
them **without being able to read them**. This document describes exactly how. The code that does it is published in
[`src/lib/crypto/`](../src/lib/crypto), with tests and fixed test vectors, so you can check every step yourself.

Since 1.16 the hosted edition can also share a cloud calendar or task list between accounts, to view or to edit. The
chapter [Sharing a calendar](#sharing-a-calendar) covers how the keys travel from one account to another.

> The self-hosted edition in this repository doesn't use this code: it keeps your calendars on the device or on your own
> CalDAV server. The module is here for transparency. It contains only the client-side cryptography, no cloud client
> and no server code.

## Primitives

| Purpose                       | Algorithm                                                    |
| ----------------------------- | ------------------------------------------------------------ |
| Password stretching           | Argon2id, 64 MiB, 3 passes, 1 lane, 32-byte output          |
| Key derivation                | HKDF-SHA-256 (empty salt unless stated)                      |
| Encryption                    | AES-256-GCM, 128-bit tag                                     |
| Deterministic ids             | HMAC-SHA-256                                                 |
| Randomness                    | `crypto.getRandomValues` (Web Crypto)                       |
| Key encapsulation (sharing)   | X-Wing: X25519 + ML-KEM-768, a hybrid KEM                    |
| Signatures (sharing)          | Ed25519 and ML-DSA-65 together, a hybrid: both must verify  |
| Safety number (sharing)       | SHA-512, 5200 rounds per person                              |

Everything in the first five rows except Argon2id is the browser's built-in Web Crypto. Argon2id comes from
[`hash-wasm`](https://github.com/Daninet/hash-wasm) 4.12.0 and runs in a Web Worker. The three sharing rows come from
the noble libraries: X-Wing with ML-KEM-768, and ML-DSA-65 (FIPS 204), from
[`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) 0.7.1, Ed25519 and the X25519 inside X-Wing
from [`@noble/curves`](https://github.com/paulmillr/noble-curves) 2.4.0, SHA-512 from
[`@noble/hashes`](https://github.com/paulmillr/noble-hashes) 2.4.0. They are loaded the first time one of them is
needed. All strings are UTF-8; `‖` means concatenation.

## Secrets

| Secret            | Where it comes from                                    | Where it goes                                   |
| ----------------- | ------------------------------------------------------ | ----------------------------------------------- |
| **Password** `P`  | You choose it (NFKC-normalised)                        | Never leaves the device                         |
| **Secret Key** `SK` | Generated on the device at sign-up: `C1` + 26 Crockford base32 characters (130 random bits), shown as `C1-XXXXXX-XXXXX-XXXXX-XXXXX-XXXXX` | Never sent. Kept on your devices and in your Recovery Kit |
| **Recovery Key** `RK` | Generated at sign-up: `R1` + 52 Crockford base32 characters (260 random bits) | Shown once, in the Recovery Kit. Never stored by the app |
| **Account key** `AMK` | 32 random bytes generated at sign-up             | Stored only *wrapped* (encrypted) with the keys below |

Parsing is forgiving: case, spaces and dashes are ignored, and `O` reads as `0`, `I`/`L` as `1`. The `C1` prefix pins
the KDF parameters, which are never read from the server, so a malicious server can't weaken them.

## From what you know to your keys

```
salt     = HKDF(SK, "cal/v1/kdf-salt", 16)
pwKey    = Argon2id(P, salt, 64 MiB, t = 3, p = 1, 32 bytes)
root     = HKDF(pwKey ‖ SK, "cal/v1/root", 32)

authKey  = base64url(HKDF(root, "cal/v1/auth", 32))     the sign-in secret the server sees
KEK      = HKDF(root, "cal/v1/kek", 32)                 wraps the account key
kekId    = hex(HKDF(KEK, "cal/v1/kek-id", 8))           names the wrap

RKEK     = HKDF(RK, "cal/v1/rk", 32)                    wraps the account key for recovery
proof    = base64url(HKDF(RK, "cal/v1/recovery-proof", 32))
verifier = hex(SHA-256(proof))                          the only trace of RK the server keeps
```

- The server never sees `P`, `SK` or the `KEK`. `authKey` and the `KEK` are separate HKDF branches of `root`, so
  knowing the sign-in secret tells nothing about the key that unwraps your data.
- Because `SK` is mixed in and never uploaded, someone who steals the server's database can't run a password-guessing
  attack, however weak the password: they would also have to guess 130 random bits.

## Working keys

```
K_data = HKDF(AMK, "cal/v1/data", 32)        calendars, events, tasks, settings
K_rem  = HKDF(AMK, "cal/v1/reminders", 32)   reminder digests
K_ids  = HKDF(AMK, "cal/v1/ids", 32)         HMAC key for row ids
```

The account key exists as bytes only while it's being wrapped or unwrapped. The app keeps the working keys as
non-extractable `CryptoKey`s: a script in the page could use them while it runs, but couldn't read them out.

The account key is stored on the server only in wrapped form, as envelopes of kind 4 (below): under the `KEK` (your
password + Secret Key) and under the `RKEK` (your Recovery Key). Changing the password or the Recovery Key re-wraps the same
account key.

## The envelope (every encrypted value)

```
header   = [version 1][suite 1][kind][padding scheme 1][key generation u32 BE]         8 bytes
rowSalt  = 32 random bytes, fresh for every encryption
AAD      = F("CAL1") ‖ F(header) ‖ F(project) ‖ F(scope) ‖ F(id) ‖ F(owner)
           F(x) = byte length of x as u16 BE ‖ x
okm      = HKDF(key, salt = rowSalt, info = "cal/v1/row" ‖ SHA-256(AAD), 76)
           encKey = okm[0..32]   commit = okm[32..64]   nonce = okm[64..76]
padded   = u32 BE length(plaintext) ‖ plaintext ‖ zero bytes
body     = AES-256-GCM(encKey, nonce, padded, AAD)      tag appended
envelope = base64(header ‖ rowSalt ‖ commit ‖ body)
```

Why it's built this way:

- **A fresh key and nonce for every value.** The random `rowSalt` derives a new AES key and nonce each time, so
  nonce reuse and per-key usage limits never come into play.
- **Key commitment.** AES-GCM alone doesn't commit to its key (a ciphertext can be crafted to open under two keys).
  The stored `commit` value closes that gap and is compared in constant time before decryption.
- **Context binding.** Where a value lives (project, table, row, owner) and what it is (`kind`) go into both the key
  derivation and the AAD. The server can't move a ciphertext to another row, table or account and have it open there.
- **Size hiding.** Plaintexts are padded to multiples of 512 bytes up to 8 KiB, then with
  [Padmé](https://lbarman.ch/blog/padme/) (at most ~12% overhead). Opening checks that every padding byte is zero.
- **Key generation.** The last four header bytes say which key of a shared calendar sealed the value (see
  [Sharing a calendar](#sharing-a-calendar)). Until 1.16 they were always 0, and they still are for everything that
  belongs to one account. The reader names the generation it expects, and a value that carries another one is refused
  before any key is tried. The field is part of the header, so it goes into the AAD and the key derivation too.

| `kind` | Value              | Key      |
| :----: | ------------------ | -------- |
| 1      | event or task (iCalendar text) | `K_data`; in a shared calendar, `K_sdata` of the generation |
| 2      | calendar (name, colour, order, …) | `K_data`; in a shared calendar, `K_sdata` of the generation |
| 3      | settings           | `K_data` |
| 4      | wrapped account key | `KEK` or `RKEK` |
| 5      | reminder list for Android | `K_rem`; in a shared calendar, `K_srem` of the generation |
| 6      | the calendar keys inside a grant | the X-Wing shared secret of that grant |

## Row ids

Events and settings rows get **deterministic, opaque ids**: `hex(HMAC-SHA-256(K_ids, label))[0..32]`, with labels such as
`"obj\n" + calendarRowId + "\n" + uid` for an event. The server sees ids it can't link back to an event's UID, and
importing the same file twice doesn't create duplicates. Calendars get random ids.

## Sharing a calendar

Since 1.16 the owner of a cloud calendar or task list can share it with other accounts, by e-mail address, to view or
to edit. The calendar stays end-to-end encrypted: it gets keys of its own, and the owner's app hands those keys to
each member's app in a form only that member can open. The service passes everything on and stores it, and holds
none of the keys. In this chapter the *owner* is the account that shares, a *member* is an account it shares with, a
*viewer* may only read and a *writer* may also edit.

```
kemSeed  = HKDF(K_data, "cal/v1/share/kem", 32)                X-Wing key pair = keygen(kemSeed); public key 1216 bytes
sigSeed  = HKDF(K_data, "cal/v1/share/sig", 32)                Ed25519 secret key; public key 32 bytes
pqSeed   = HKDF(K_data, "cal/v1/share/mldsa", 32)              ML-DSA-65 key pair = ML-DSA.KeyGen_internal(pqSeed)
                                                               (FIPS 204); public key 1952 bytes
ownKey   = HKDF(K_data, "cal/v1/share/own", 32)                the account's own key, checked by nobody else
card     = {"v":2,"u":userId,"k":b64(kemPublic),"s":b64(sigPublic),"q":b64(pqPublic),"p":b64(selfSig)}
           selfSig = Sig(the card's own keys,
                         "cal/v1/share/card" ‖ F(project) ‖ F(userId) ‖ F(kemPublic) ‖ F(sigPublic) ‖ F(pqPublic))
cardId   = hex(SHA-256(kemPublic ‖ sigPublic ‖ pqPublic))      names a card
pqHash   = hex(SHA-256(pqPublic))                              names an ML-DSA key in a roster

M'       = "cal/v1/share/ed25519+ml-dsa-65" ‖ M                 M: the message of a document, below
Sig(M)   = Ed25519.Sign(sigSeed, M') ‖ ML-DSA-65.Sign(pqSecret, M', ctx = "cal/v1/share")
                                                               64 + 3309 = 3373 bytes, both halves always checked

CK_g     = 32 random bytes                                     the calendar key of generation g = 0, 1, 2, …
K_sdata  = HKDF(CK_g, "cal/v1/share/data", 32)                 the calendar's details, its events and tasks
K_srem   = HKDF(CK_g, "cal/v1/share/reminders", 32)            its reminder list
K_sids   = HKDF(CK_0, "cal/v1/share/ids", 32)                  HMAC key for row ids, always from generation 0

(ct, ss) = X-Wing.encapsulate(member's kemPublic)              ct 1120 bytes, ss 32 bytes
kw       = ss                                                  for a member
kw       = HKDF(ss, salt = ownKey, "cal/v1/share/own-grant", 32)   for the owner's grant to itself
w        = envelope of kind 6 under kw, context {project, "share", calendarId, memberId}, of
           {"v":2,"c":calendarId,"o":ownerId,"keys":[{"g":0,"k":b64(CK_0)},…]}
grant    = {"v":2,"c":calendarId,"o":ownerId,"m":memberId,"ct":b64(ct),"w":w,"sig":b64(sig)}
           sig = Sig(owner, "cal/v1/share/grant" ‖ F(project) ‖ F(c) ‖ F(o) ‖ F(m) ‖ F(ct) ‖ F(w))

body     = {"v":2,"c":calendarId,"o":ownerId,"n":version,"g":current generation,
            "members":[{"u":userId,"r":"r"|"w","s":b64(sigPublic),"q":pqHash,"k":cardId}],
            "former":[{"u":userId,"s":b64(sigPublic),"q":pqHash,"g":generation from which their writes no longer count}],
            "at":milliseconds}                                 as JSON text
m        = "cal/v1/share/roster" ‖ F(project) ‖ u32(byte length of body) ‖ body
roster   = {"b":body,"sig":b64(Sig(owner, m)),"own":b64(tag)}
           tag = HMAC-SHA-256(HKDF(owner's ownKey, "cal/v1/share/own-roster", 32), m)

item     = Sig(author, "cal/v1/share/item"   ‖ F(project) ‖ F(calendarId) ‖ F(rowId) ‖ F(authorId) ‖ u32(g) ‖ SHA-256(content))
meta     = Sig(owner,  "cal/v1/share/meta"   ‖ F(project) ‖ F(calendarId) ‖ F(authorId) ‖ u32(g) ‖ SHA-256(content))
digest   = Sig(author, "cal/v1/share/digest" ‖ F(project) ‖ F(calendarId) ‖ F(authorId) ‖ u32(g) ‖ SHA-256(content))
           authorId = the author's user id, as the value names it (the owner's for meta)
```

`F(x)` is the envelope's (byte length as u16 BE ‖ x), `u32` is big-endian, `b64` is standard base64. A label stands in
front of a signed message without a length. All documents (cards, grants and what they seal, rosters) are of version
2; version 1, signed with Ed25519 alone, is read nowhere.

Why it's built this way:

- **The identity is derived, not stored.** All three key pairs and the account's own key come from `K_data`, so every
  device of an account has the same identity as soon as it has unlocked the account, and no secret half is ever
  uploaded or written down. Each purpose has its own HKDF label, so the identity is unrelated to every other key of the
  account.
- **A hybrid key exchange.** X-Wing combines X25519 with ML-KEM-768. Someone who records a grant today and later
  breaks one of the two still can't open it.
- **Hybrid signatures, both halves always.** Every signature in sharing is an Ed25519 signature and an ML-DSA-65
  signature of the same bytes, and it counts only when both verify: Ed25519 strictly (RFC 8032, no ZIP 215 leniency),
  ML-DSA-65 with FIPS 204's ML-DSA.Verify and the same context. Both are always checked, and no form with one half is
  made or read. A signature has a fixed length (4500 characters of base64), so one with a half missing doesn't even
  parse. `M'` names the pair of algorithms, and every `M` starts with a label of its own and gives each field with its
  length, so a half can't be moved to another document or another kind of document. Forging a signature takes
  breaking both Ed25519 and ML-DSA-65.
- **ML-DSA signs hedged.** That is FIPS 204's default: 32 fresh random bytes go into every signature. The library is
  plain JavaScript and nothing in it is constant-time. Signed deterministically, the same message signed again (a
  roster, the calendar's details or a reminder list written once more) would run exactly the same computation again,
  which is what fault attacks and side channels averaged over many runs need. With a broken random source, a hedged
  signature is still as strong as a deterministic one. Ed25519 stays deterministic (RFC 8032). Only the test vectors
  fix ML-DSA's randomness.
- **The account's own key.** `ownKey` never leaves the account's devices and goes into nothing anybody else could
  check. It answers one question for the owner's own devices: did this account make it? Every roster carries a tag
  made with it, and the owner's grant to itself is sealed with a key bound to it. The owner's devices take a roster of
  their own calendar only with the right tag, and open their own grant only with that key, on top of the signatures.
  So even someone who can forge both halves of the owner's signatures can't make the owner's devices take a roster or
  a key of their own calendar that the account didn't make. Members don't hold the key and don't check the tag.
- **Signatures, because encryption alone doesn't say who wrote something.** Every member of a calendar holds its
  keys, viewers included. Without author signatures a viewer could write an item that opens correctly for everybody
  else. With them, a viewer can't forge one, not even together with the service.
- **Key generations, because access ends.** When somebody is removed, everything written afterwards uses a key that
  person never received.
- **Row ids from generation 0.** An item's row id is `hex(HMAC-SHA-256(K_sids, "obj\n" + calendarId + "\n" + uid))[0..32]`,
  the construction of [Row ids](#row-ids) with the calendar's id key in place of the account's. Because `K_sids`
  always comes from `CK_0`, an item keeps its id whichever generation it was last written with, and every member
  computes the same id for the same UID. This is why every grant carries `CK_0`.

### Cards and the safety number

The card is the public half of an identity: the three public keys and the account's user id, signed with the card's
own signing keys. A reader checks its form, the key sizes, that it names the person expected, and the signature (both
halves). That proves that whoever made the card holds the secret keys. It does not prove that the keys belong to the
person: the service passes cards on, and could pass on one of its own. Two things stand against that.

- **The first card the account acts on is remembered.** An app notes a person's `cardId` in the account's own
  end-to-end encrypted settings when the account first acts on that card: when it accepts that person's invitation (the
  owner's card), or when the owner confirms that person or compares their safety number (a member's card). A card the
  service merely lists, with an invitation or for somebody who accepted one, is compared with what is noted but never
  noted itself, and nothing is ever noted under the account's own id. Every device of the account that has read the
  settings knows the card (see [Known limits](#known-limits) for a device that hasn't). If the service later presents
  a different card for that person, the app reports "keys changed": it hands nothing over to that person, and takes
  nothing new from such an owner, until the two have compared the safety number again.
- **The safety number.** It is Signal's numeric fingerprint, computed over both cards. Per person, with `key` = the
  32 bytes of the person's `cardId` (so all three public keys): `h = SHA-512(0x00 0x00 ‖ key ‖ utf8(userId) ‖ key)`,
  then 5199 times `h = SHA-512(h ‖ key)`, 5200 hashes in all. The first 30 bytes of `h` are read as six 5-byte
  big-endian numbers, each taken mod 100000 and written with five digits. That gives 30 digits per person. The two
  halves, sorted, give 60 digits, shown as 12 groups of 5. Each half is worth about 100 bits (10^30 ≈ 2^99.7): to show
  somebody a card of its own with the real person's half, the service would have to find keys whose half matches it,
  some 10^30 tries of 5200 hashes each. A card that differs in any key, the ML-DSA key included, has another `cardId`
  and so, but for that chance, another half: the `cardId` covers the whole X-Wing key (its ML-KEM-768 and its X25519
  part), the Ed25519 key and the ML-DSA-65 key. Against a quantum computer, Grover's search for such keys would still
  take about 2^50 steps one after another, each its own key pair, SHA-256 and 5200 SHA-512 inside the quantum
  computer, which no machine in view comes near. Since a card never changes, the search could start long before the
  comparison, so it is that number of steps in a row that bounds it, not the time left.

Both apps arrive at the same number only if each holds the other's real card. Two people who compare it over a
channel the service doesn't control (in person, on a call) therefore know that nobody put other keys between them.
The app records the comparison together with exactly the card the number was computed from.

### Calendar keys and generations

A calendar that becomes shared gets a new random id and a first key, `CK_0`, made by the owner's app. Its details,
events, tasks and reminder list are sealed in the same [envelope](#the-envelope-every-encrypted-value) as private
data, with three differences: the key is a working key of the calendar, the header's key generation is `g`, and the
owner in the context is always the calendar's owner, whoever writes. A reader takes `g` from the header, picks that
generation's key and opens with `g` as the expected generation.

A new generation starts whenever somebody loses access or the right to edit: removed by the owner, left, the account
gone, or changed from writer to viewer. The owner's app makes `CK_g+1`, where `g` is the highest generation it holds
or has seen in a roster or grant it verified, never a number the service names. It then signs a new roster and makes a
new grant for itself and for every member who stays (a [withheld one](#the-grant) for a member held back). Items
written before are **not** encrypted again; they stay readable under their old generation, for the people who had it.

### The grant

A grant carries the calendar keys to one member. Only the owner's app makes one, and only for a card it has
remembered. It encapsulates a fresh secret to the member's X-Wing key, seals the list of keys under that secret in an
envelope of kind 6 that is bound to the calendar and the member, and signs the whole with both of the owner's signing
keys. The list always holds generation 0 and the newest 63 others, 64 at most (what that means after many key changes
is under [Known limits](#known-limits)). The owner also makes a grant addressed
to itself, which is how the owner's other devices get the keys. Its list is sealed under a key derived from the
secret and the account's own key (`kw` above), so it opens only with that key: no grant made by anybody else, even
with both of the owner's signatures forged, ever adds a key to the owner's own calendar.

The member's app checks, in this order, and stops at the first failure:

1. the grant's form and sizes;
2. that it names this calendar, this owner and this member;
3. the owner's signature, both halves, with the owner's remembered card;
4. that the encapsulated secret opens with the member's own key, and the envelope with that secret (for the owner's
   own grant, with the key derived from it and the account's own key), as kind 6, for this calendar and this member;
5. that the sealed list names the same calendar and owner again;
6. that it holds between 1 and 64 keys of 32 bytes, each generation once, generation 0 among them.

A grant that brings a different key for a generation the device already holds is refused ("keys changed"): a key is
never replaced.

**A withheld grant** has the same form, names the member and is signed by the owner, but its secret is encapsulated to
a throwaway X-Wing key whose secret half is discarded at once, around a random key, so nobody can open it
(`makeWithheldGrant`). The service accepts a new generation only with a grant for every member who stays. A member who
stays but whose card the owner's app can't check at that moment (the service shows a different card than the
remembered one) gets such a grant in a new generation, such as the one that takes somebody else out, and so does a
member the owner took out too whose own removal comes with a later generation (one removal per generation). Each keeps
the roster entry the last verified roster had; their app can't open the grant and keeps the keys it had. Removing
somebody therefore never waits for someone else's keys, and a member who was held back receives the new generation
only with the next one the owner's app makes after their safety number has been compared again.

### The roster

The roster is the owner's signed statement of who may read and who may write. It is signed, not encrypted: it holds
account ids, roles, public Ed25519 keys, hashes of the ML-DSA keys and the generation number, which the service
knows anyway.

| Field | Meaning |
| ----- | ------- |
| `n` | The roster's version. One higher with every change |
| `g` | The current key generation |
| `members` | Up to 20 people: user id, role (`r` view, `w` edit), Ed25519 key, `pqHash` of the ML-DSA key, `cardId` |
| `former` | Up to 50 people who used to be writers, each with Ed25519 key, `pqHash` and the generation from which their writes no longer count |
| `own` (outside the body) | The owner's tag, made with the account's own key; only the owner's own devices check it |

People are named by the hash of their ML-DSA key, not the key: the keys themselves (2604 characters each) would make
the largest roster some 204 000 characters. A value they write carries the key (below).

A reader checks the owner's signature (both halves) with the owner's remembered card; on the owner's own devices, for
a calendar of their own, it checks the tag with the account's own key as well. It reads the body from exactly the
bytes it checked, decoded again, not from the text it was handed: a text with an unpaired surrogate encodes like one
with U+FFFD in its place, so the two would share a signature. Then it checks that the roster is for
this calendar and this owner, and refuses one whose version is lower than the highest it has seen for that calendar
and owner. A roster that names the owner among `members` or `former` is refused, however it is signed: the owner's
values verify with the owner's card alone.
That highest version is kept in the account's encrypted settings, per calendar and owner, so the service can't hand
out an old roster again to a device of an account that has seen a newer one, and a roster of anybody else can't raise
the number the real owner's rosters must pass.

Nor is a second roster of the version already held taken. The owner's app makes one roster per version and the hosted
service stores each version once, so two rosters of one version whose content differs (all but the time; people
compared in a fixed order) are a fork: two rosters the owner's keys signed, shown by turns. The one held stays. On the
owner's devices the calendar is then held as for a roster the owner's app didn't make (below); on a member's device it
is read-only and shows the owner's keys as changed, and nothing else of that answer is taken, its grant neither, until
a roster of a higher version comes. The same holds on a member's device for a roster that names the account with keys
other than its own card's (Ed25519 key, `pqHash`, `cardId`): the owner confirmed a card the service put in, and
whoever holds it could write as the account. A device that never held the roster of that version can't tell.

A writer who leaves, is removed or becomes a viewer moves to `former` with the new generation, so that what they wrote
before still counts. A viewer never does, and a former writer made a viewer keeps the entry of then. A former writer
who is made a writer again leaves `former`, whether by a change of role or by a new invitation the owner confirms with
the right to edit; a later removal or demotion gives them a new entry with its own generation, so that what they wrote
in between still counts. Invited again as a viewer, they keep their entry. A former writer keeps the Ed25519 key and
the `pqHash` in the roster, so what they wrote before still verifies.

### Author signatures and what a reader accepts

Every value written to a shared calendar carries its author's user id and signature inside the sealed plaintext. A
value written by anybody but the owner also carries the author's ML-DSA public key, since the roster names it only by
its hash; the owner's values carry none (the owner's card has the key). A carried key counts only when its SHA-256 is
the `pqHash` the roster gives for that author. The signed message names the author the value names (the owner, for the
calendar's details), so a signature is bound to its author by what it signs, not only by the keys it verifies with.

| Value | Sealed as | Who may sign | Signed message |
| ----- | --------- | ------------ | -------------- |
| Event or task | kind 1, `K_sdata` | owner or a writer | `item`: calendar, row id, author, generation, hash of the iCalendar text |
| Calendar details (name, colour, description, the list of people) | kind 2, `K_sdata` | owner only | `meta`: calendar, author (the owner), generation, hash of the details |
| Reminder list for Android | kind 5, `K_srem` | owner or a writer | `digest`: calendar, author, generation, hash of the list |

An event or task counts only when all of this holds:

1. the envelope opens with the key of the generation its header names, for its row and the calendar's owner;
2. the plaintext names the same calendar;
3. the author is somebody whose writes count at that generation by the verified roster: the owner, a member with
   role `w`, or a former writer whose roster generation is higher than the item's; and the signature verifies, both
   halves, with that person's keys;
4. the generation is not lower than the one at which this device accepted the same item before.

The calendar's details count only when signed by the owner. An item that fails is not shown and is not taken for a
deletion: the device keeps the copy it has and counts the item as unreadable. The reminder list is the exception
described under [Known limits](#known-limits).

While a device holds no verified roster for a calendar (it hasn't read one yet, or, on the owner's devices, the service
shows a roster the account didn't make), the owner's values still count, checked with the owner's card (the account's
own on the owner's devices, the remembered one elsewhere), and nobody else's do. The owner never depends on a roster to
read what they wrote.

### Sizes

Every document is ASCII. The largest ones, with every id at 128 characters (the most `share.ts` takes), generations
at 2^32 - 1 and versions and times at 2^53 - 1:

```
base64   X-Wing key 1216 → 1624, ciphertext 1120 → 1496, Ed25519 key 32 → 44,
         ML-DSA-65 key 1952 → 2604, Sig 3373 → 4500, roster tag 32 → 44
card     42 (JSON) + 128 (u) + 1624 + 44 + 2604 + 4500                          =  8 942   limit 10 240
grant    keys sealed in w: {"v","c","o","keys"} with 64 entries {"g","k"}        =  4 629 bytes
         (12 + 128 + 7 + 128 + 10 + 64 × 57 + the digits of g (1 + 63 × 10) + 63 + 2)
         envelope: 8 + 32 + 32 + 5120 (4 + 4 629, to a multiple of 512) + 16    =  5 208 bytes → w 6 944
         52 (JSON) + 3 × 128 (c, o, m) + 1496 + 6944 + 4500                       = 13 376   limit 16 384
roster   body: 360 (its fields, empty lists) + 20 members × 337 + 19 + 50 former × 273 + 49 = 20 818
         as a string in the outer JSON its 1 120 quotes take a backslash each    = 21 938
         26 (JSON) + 21 938 + 4500 + 44                                           = 26 508   limit 32 768
```

`share.ts` refuses longer texts (`MAX_CARD_LENGTH`, `MAX_GRANT_LENGTH`, `MAX_ROSTER_LENGTH`), and `share.test.ts`
checks that the largest documents are exactly these lengths. The signature, the author and the carried key add at
most 7 161 characters to a value before it is sealed, so a shared item is some 7 KB larger than the same item in a
private calendar.

The calendar's details, signed by the owner alone, are checked for size before a calendar is shared and before every
later write. Details that wouldn't fit with the signature (a very long description, say) are refused as too large before
the share exists, not after it. The account's settings about sharing are one encrypted value with a limit of its own.
The owner's last word on 25 calendars of 20 people each fits in it, with room for the remembered cards of about 29 more
people; an account whose calendars each hold different people keeps about 140 to 180 of them. A change that wouldn't fit
is refused as too large, with nothing sent, and the app says that this is the reason.

Signing costs time as well. Measured in Node 24 on one x86-64 core: ML-DSA-65 signs (hedged) in about 11 ms and
verifies in 2.9 ms, Ed25519 in 1 ms and 2.3 ms. A new generation for 20 members (21 grants and a roster) takes about
0.4 s, and checking 2000 items about 11 s, twice as long as with Ed25519 alone; a phone is some 2 to 4 times slower.

### What the app trusts

The service stores and delivers; these rules decide what a device does with what it is handed.

- **A share counts only if this account made or accepted it.** Before an app creates a shared calendar or accepts an
  invitation, it notes that in the account's end-to-end encrypted settings, with the calendar, the owner and the
  owner's card. A calendar the service lists without such a note is ignored and reported. While the notes can't be
  read, nothing new is accepted. A device takes the service's word that the notes don't exist only while it holds
  none itself and the service lists nothing that only this account can have started (a calendar it made, a
  membership, an invitation it accepted); once it lists such a thing, the notes are read again and, still missing,
  count as unreadable. A device that never held the notes can't tell withheld notes from none while the service also
  hides all of that (see [Known limits](#known-limits)).
- **A calendar id belongs to one owner for good.** The owner a calendar is known with on the account (it made it, or
  accepted it from that owner first) is the only one: an invitation of anybody else for that id is not offered and
  not accepted, and a listing that names another owner for it never replaces what the device holds. If the service
  swaps the owner, the calendar stays as it was, read-only, the app warns about it, and nothing is ever encrypted with
  the other owner's keys.
- **An invitation keeps its own id and address.** The service gives each invitation its id. If it answers a new
  invitation with the id of another invitation of the owner's, one for another calendar or one sent to another address,
  the app refuses the answer: the invitation fails, and the other invitation stays as it was, with everything the owner
  decided there. Inviting the same address to the same calendar again keeps the same id.
- **Nobody gets the keys before the owner confirms them.** Which account accepted an invitation, and its card, are the
  service's word. The owner's app shows the person who accepted (by the address the owner typed, with the name the
  service gives marked as the service's word, and the safety number to compare) and makes a grant only once the owner
  confirms exactly that person with exactly the card shown at that moment, and only then remembers that card. The
  owner's own account is never such a person: an invitation the service answers with it is not shown or confirmed. The
  confirmation is kept in the owner's encrypted settings, with the invitation and as the owner's last word on that
  person in that calendar, bound to the person and the card, so every device of the owner honours it and the service
  can't make one up or move it to another person, card or calendar; if the card differs when the grant is made,
  nothing is handed over. The one exception: a person whose safety number the owner compared, with that very card,
  under the very address the invitation went to, and on whom the owner's last word in this calendar is not a removal.
  Anybody else, such as a person compared under another address or one the owner removed before, waits for the owner's
  confirmation, and the app says why. A hand-over under the exception is noted as the owner's confirmation too, with
  the card, before any key goes out, and only a device anchored to the calendar (below) makes one.
- **One rule for every grant.** The owner's encrypted settings keep the owner's last word on each person in each
  calendar: confirmed, with a card, or taken out. The owner's app makes a grant that opens for a person, those of a new
  generation included, only when that last word is a confirmation and the card is exactly the one confirmed then or one
  whose safety number was compared later. Anybody else in a new generation gets a [withheld grant](#the-grant). The same
  rule decides a member's entry in a new roster (with a card that doesn't meet it, the entry stays as the last roster
  had it) and who gets the right to write. The last word belongs to the person and the calendar, not to an invitation:
  whichever invitation the service shows a person under, and however often the owner invites them again, a removal
  stands until the owner confirms them again, and a removal still waiting for its new generation stays waiting. Of two
  words written on two devices that hadn't seen each other's, the removal wins, so a confirmation never undoes a removal
  it didn't know of. A confirmation doesn't expire: it is kept as long as the calendar exists. Nothing the service shows
  (a roster, a card, a member's state) and no signature is enough: nobody is remembered on the service's listing
  alone (a person who accepted one of the owner's invitations is remembered when the owner confirms them, a member
  listed in a roster never on its word). So a service that could forge every signature of the owner still gets no
  key out of the owner's app.
- **The owner's app builds the member list from what it verified and from the owner's own decisions.** A new roster
  starts from the last roster the app verified. A person joins only through an invitation the owner made and the
  owner's confirmation, with the role the owner chose; a role changes only when the owner changes it. What the
  service says about members never goes into a roster. The service can cause a removal, by no longer listing someone
  as a member. It can't raise a role, or add a person the owner didn't confirm. A roster of one of the account's own
  calendars that lacks the account's tag, or names anybody the owner never decided on for that calendar (confirmed, or
  taken out since), wasn't made by the owner's app: it isn't taken, whatever its signatures, the app warns about it, and
  while the service shows it nothing is done to that calendar (no new generation, confirmation, role change or removal).
  The owner's own items and the calendar's details stay readable meanwhile.
- **An owner's device acts by itself only on a calendar it is anchored to.** Two things the owner's app does without
  being asked: it makes a new generation after somebody left or was taken out, and it hands keys to a person under the
  exception above. Both happen only on a device that is anchored to the calendar: the one that created it, or one on
  which the owner acted on it (invited, confirmed or removed somebody, changed a role). The anchor is a flag kept
  encrypted on the device, which the service can't set or roll back. Any other device of the owner's shows the calendar
  as the settings and the verified roster say, shows a person waiting for keys as still to be confirmed, and does
  nothing for that calendar until the owner acts on it there; from then on it is anchored too. A device that holds the
  settings merges its own copy with the service's at every read and keeps the newer word, so an older copy handed to it
  never undoes a removal it saw.
- **A device writes only with the newest generation it has seen** in a verified roster or grant. The highest
  generation seen is kept with the highest roster version, per calendar and owner, in the account's encrypted
  settings, so every device of the account knows it once it has read them. If a device doesn't hold that key yet, the
  calendar is read-only on it until the grant arrives. While a removal the owner made has no new generation yet, the
  owner's devices don't write to the calendar at all.
- **A device never takes an item, or the calendar's details, at an older generation than it accepted them at.** An
  older copy handed out again is refused, so an older name, description or list of people sealed with an older
  generation is not taken back either.

## What the service can and can't see

| Encrypted on your device | Visible to the service |
| ------------------------ | ---------------------- |
| Calendar names, colours, descriptions, order | Your e-mail address (and name, if you give one) |
| Every event and task in full: title, times, repeat rules, place, notes, guests, reminders | How many calendars and items you have, which item belongs to which calendar |
| All settings, holiday calendars, subscription addresses | Approximate sizes (after padding) |
| Your profile picture, reminder digests | When items are created, changed and deleted; your signed-in devices |
| A shared calendar's name, colour and description, its events and tasks, its reminder list, and the list of people kept inside it (their addresses and names) | Which accounts share a calendar, who owns it, each person's role (view or edit), the state of each invitation and membership, and when each changed |
| The calendar keys of every generation. Each account's sharing secrets, its own key included, are never stored at all | Each account's card (public keys only) and the signed roster (account ids, roles, public Ed25519 keys and hashes of the ML-DSA keys, the generation number) |
| | A keyed hash of an invited e-mail address, until the invitation is matched to an account or ends |

The service *can* refuse service, delete data, or hand back an older copy of an item. It *can't* read your data, or
change an item, move it or slip it into another account without your devices rejecting it.

For a shared calendar the service *can* also take a person out (the owner's app then starts a new key generation), and
withhold or delay invitations, grants, rosters and items. It *can't* read the calendar, raise anyone's role, add a
person the owner didn't confirm, or make a device accept an item that nobody with the right to edit signed. It does
decide which account an invitation leads to and which card it shows for that account; whether that can put keys of
its own in a person's place depends on the safety number: see the first sharing point below.

## Known limits

- **The web app's code comes from the server.** In a browser, the app is loaded from calendar.patryk.pro at each start;
  whoever controls that server could serve code that leaks keys. A strict Content-Security-Policy blocks injected
  scripts, not a changed app. The [Android app](https://play.google.com/store/apps/details?id=pro.patryk.calendar)
  ships its code inside the signed APK and doesn't have this weakness.
- **The account key isn't rotated.** A new password or Recovery Key stops the old one from working with the service,
  but someone who already holds an old secret *and* a copy of your encrypted data from before the change can still
  open that copy.
- **Lose the password and the Recovery Kit, lose the data.** Nobody can recover it, including the service.

Sharing adds these:

- **Confirming a person without comparing the safety number trusts the service.** The service decides which account
  an invitation leads to and passes the cards on. No key leaves before the owner confirms the person who accepted, but
  an owner who confirms without comparing the safety number accepts the service's word that this is the person
  invited, with their real card: the service could put an account and keys of its own in that place. In the same way
  an invited person who accepts without comparing trusts the service on who the owner is. A card that changes later
  is detected and blocks every further hand-over to it.
- **Removing someone doesn't take anything back.** Their devices keep what they already had, including the keys of the
  generations up to their removal. Items written before the removal are not encrypted again; they stay under their old
  generation. Everything written afterwards uses the new key, which the removed person never received. Until the new
  generation is made, the owner's devices write nothing to the calendar, but the other members' apps, which don't know
  of the removal yet, still write with the generation they hold. The ids the items are stored under stay those of
  generation 0, whose key the person keeps: shown the stored items (only the service could), they can tell which one
  holds an item whose UID they know and see it change, its size and time, not what it says.
- **A member held back from a new generation stays behind.** A member whose card can't be checked when a new
  generation is made keeps the generations they had and gets the new one only once their safety number has been
  compared again; until then the calendar is read-only for them, and the owner's app shows their keys as changed.
- **New keys after somebody leaves wait for an anchored device.** The new generation is made only by a device of the
  owner's that is anchored to the calendar (it created the calendar, or the owner acted on it there). A device that
  isn't, a new one say, makes none until the owner does something for the calendar on it. If that is the only device the
  owner uses for a while, the person who left keeps a key that still opens what the members write, for that long.
- **A former writer together with the service can still forge items at old generations.** A person who could edit and
  was removed or made a viewer stays in the roster as a former writer, so that what they wrote still counts, and they
  still hold the old keys. If the service stores it for them, an item sealed and signed at a generation from before
  their removal or demotion is accepted by a device that has not yet accepted that item at a higher generation: a new
  item as well as an older version of an existing one. The app can't tell such an item from one written before. A
  signature at an old generation carries no time that could be trusted, and a device that never saw the calendar
  before (a member's new device) has no history to compare it with, so refusing items that first appear afterwards
  would also hide what the person really wrote, on every such device. Alone the person can't: a removed person is no
  longer in the calendar, and the hosted service refuses writes from a viewer and clears away what is not stored as
  the calendar's items are. That a writer made a viewer, who is still in the calendar, can't plant such an item
  therefore relies on the service's refusal and clean-up, not on the encryption. Closing this would need the owner to
  sign the former writer's items, or a list of them, at the removal or demotion, which the format doesn't have yet. A
  removed viewer can't do this: a viewer's signature never counts.
- **The Android app doesn't check the author's signature of a shared reminder list.** The web app checks it, both
  halves, with the writers' keys from the roster, before it decides whether the list has to be written again. The
  Android app, the one reader that reminds from the list, checks that it opens with the right key for the right
  calendar, not who signed it. The phone is only
  given reminder keys from the generation in use onwards, so the writer is someone in the calendar now. A writer gains
  nothing by this: a writer can give everybody any reminder anyway, with an event that carries it. A viewer holds the
  key too but can't store a list the phones take: the hosted service lets only people who may edit write it, and the
  phones read only a list stored that way. A viewer together with the service could give the others' phones wrong
  reminders. They could not change an event: Done on such a reminder completes a task only when the title the
  reminder showed is that task's own, and opens the task otherwise. Closing this takes checking the list's signatures
  on Android (ML-DSA-65 and Ed25519, with the writers' keys from the roster).
- **The service can withhold or delay, and deletions are not authenticated.** As for private data, the service can
  make an item look deleted, or not deliver it.
- **A device shown only old data keeps acting on old state.** The service can keep handing a device an old roster and
  old items. What bounds this is what was seen before: the highest roster version and generation the account has seen
  for that calendar and owner, the content of the roster held at that version, and the generation at which the device
  accepted each item and the calendar's details. A device that was never shown anything newer can't tell.
- **A new device can be shown older settings, or none.** An account's encrypted settings about sharing are a value the
  service keeps, and nothing the service can't roll back on its own says how new they are, or that they exist. A
  device that holds them keeps what it saw: its copy is merged with every copy it reads, and a removal is never undone
  by an older word. But a device that never saw the newer state (a new device of any account, the owner's or a
  member's, or one whose stored data is gone) knows only what the copy it is shown says: the remembered cards, the
  invitations accepted, the highest roster versions and generations. Shown no settings at all, while the service also
  hides every calendar the account made or is in (were one listed, the missing settings would not be believed), the
  device looks like one of an account that never shared: an invitation from a person the account knows, with a card of
  the service's own, is shown there without "keys changed", and accepting it remembers that card. Only comparing the
  safety number before accepting shows it. Shown older settings, a member's new device takes older rosters and grants
  as far as those settings allow, and writes with the generation they give, which a person removed since may hold. For
  the owner, a new device can be shown a consistent older state: settings, roster and the owner's own grant from
  before somebody was removed. Such a device can't tell. It takes that roster and shows the removed person as a
  member. By itself it makes no new generation and hands nobody a key, because it isn't anchored to the calendar, but
  two things stay open. What it writes to the calendar is sealed with the generation of that roster, which the removed
  person holds, so they can read it if the service gives it to them. And once the owner acts on that calendar on that
  device (invites, confirms, changes a role or removes somebody there), the device is anchored and builds on the older
  state, so a person the owner removed on another device could be handed the keys of a new generation again. Closing
  this needs state the service can't roll back on its own (the owner's devices vouching for each other's latest
  settings, say), which the format doesn't have yet. Until then, comparing the people shown on a new device with
  another device before acting there avoids it, and on any account, so does comparing the safety number before
  accepting an invitation.
- **An invitation the service stops listing is noted as over, also on a device that never held the calendar.** So a
  service that hides a membership from a member's new device ends it in the settings for every device of that account;
  the calendar is then not taken there either, until the owner invites the person again. A calendar the account made is
  noted as gone only by the device that deleted it, or by one that held it.
- **The post-quantum halves come from a library that only its author has reviewed, and that isn't constant-time.**
  X25519 and Ed25519 come from `@noble/curves` 2.4.0, and SHA-512 from `@noble/hashes` 2.4.0, both audited
  independently, though not at these versions: `@noble/curves` last at 2.3.0 (Trail of Bits, August 2026),
  `@noble/hashes` at 1.0.0 (Cure53, 2022). ML-KEM-768, the X-Wing combiner and ML-DSA-65 come from
  `@noble/post-quantum` 0.7.1, which so far has been reviewed only by its own author (at 0.6.1, April 2026, as its README
  says), never independently. Being plain JavaScript, it isn't constant-time: a timing or other side channel on the
  device could leak its secret keys, and then only the classical half would stand. The versions are pinned exactly
  (`package.json`, and the lockfile's hashes). The known-answer tests and a second X-Wing built from Node's own
  ML-KEM-768 and X25519 (see [Check it yourself](#check-it-yourself)) show that the library computes what the standards
  say, not that it leaks nothing; they also stop an update of the library that computes anything else (a changed
  X-Wing would change every card). A grant is decapsulated only after both halves of the owner's signature on it hold,
  so nobody without the owner's keys, the service included, can have a device decapsulate ciphertexts of their
  choosing, which a timing attack on ML-KEM's decapsulation needs by the thousand. X-Wing itself is still a draft
  specification (draft-connolly-cfrg-xwing-kem-11, September 2026, informational); its test vectors are the same from
  draft 06 to 11.
- **Breaking one primitive gives an attacker (the service, or anybody with its data) next to nothing.**
  - The elliptic curves (X25519 and Ed25519, say with a quantum computer): nothing. The keys in grants stay sealed by
    ML-KEM-768, and no signature can be made without ML-DSA-65 as well.
  - ML-DSA-65 alone: nothing. Every signature still needs Ed25519.
  - ML-KEM-768 alone: nothing. The grants stay sealed by X25519, and the signatures aren't touched.
  - SHA-256: HKDF, HMAC and the envelopes use it only as a keyed function, which a collision attack doesn't break;
    Ed25519 hashes with SHA-512 behind a secret nonce, and ML-DSA and ML-KEM use SHA-3. But an author signature covers
    the SHA-256 of the value (both halves sign that hash), so someone who could get an author to sign one of two
    crafted values with the same hash could make the other count in its place. A second preimage, much more than a
    collision, would give more: a card with other keys but the same `cardId` would pass the remembered card, the
    owner's confirmation and the safety number, and a member's ML-DSA key could be swapped for another with the hash
    the roster names, leaving only Ed25519 for that member's values. So the binding of an author signature to the
    value is as strong as SHA-256's resistance to collisions, about 128 bits against classical attackers (a quantum
    search for collisions needs about as much quantum memory as it saves steps, and is not counted as faster); the
    composite ML-DSA signatures of RFC 10073 hash the message with SHA-512 instead, which this format doesn't do. A
    break of SHA-256 as a keyed function would break the envelopes of all data, private as well as shared.
  - SHA-3: ML-KEM-768 and ML-DSA-65 are built on it, and so is X-Wing's combiner (SHA3-256 over both shared secrets,
    the X25519 ciphertext and key) and the expansion of its seed (SHAKE256). The classical halves don't use it, and
    X25519's secret goes into the combiner, so a weakness of SHA-3 short of ignoring part of what it hashes leaves the
    grants sealed by X25519 and the signatures made by Ed25519; together with a break of the elliptic curves it would
    weaken both halves at once.
- **Breaking two together.** The elliptic curves and ML-KEM-768: the grants the service keeps open, so whoever holds
  them reads every shared calendar. The elliptic curves and ML-DSA-65 (both halves of every signature): the attacker
  can sign in anybody's name. The owner's devices still take no roster and no key of their own calendar that the
  account didn't make (the tag and the own grant need the account's own key), and hand keys to nobody the owner didn't
  confirm; the keys they hand out stay sealed by X-Wing. They do take forged author signatures, though: anybody who
  holds a key of the calendar (a member, a viewer included, a former member for the generations they had, or the service
  together with one of them) can then write items and the calendar's details (name, description, people) in the name of
  the owner or of any writer, and the owner's devices show them as such. The members' devices are open to that too, and
  to more: a forged roster can change for them who may write, and a forged grant of a newer generation with a key of the
  attacker's makes them write with it, so that what they write from then on can be read. Remembering the owner's card
  doesn't help there: nothing has to be swapped.
- **A roster keeps only the newest 50 former writers.** When one more joins them, the oldest entry is dropped, and
  what that person wrote is no longer accepted until somebody who may edit saves it again.
- **A grant carries only the newest 64 generations.** It holds generation 0 and the newest 63 others, and items are
  never encrypted again with a newer key: only an item that is saved again is. After more than 63 key changes of a
  calendar (every removal, every writer made a viewer and every new generation after somebody left makes one), a device
  that gets its keys from a grant only from then on (a new device, one whose stored data is gone, a member who joins)
  holds no key of the oldest generations but 0, and an item last written with one of them can't be opened there.
  Devices that held those keys before keep them, and saving such an item again encrypts it with the current
  generation. Closing this needs the keys of every generation handed on, or old items encrypted again before their
  generation leaves the grant, which the format doesn't have yet.
- **A writer can change or delete any item of the calendar.** That is what the right to edit means; there is no
  history of items.
- **A card can't be replaced.** An account's sharing identity lasts as long as its account key, which isn't rotated.

## If a primitive stops holding

What each protection rests on, and what a break would open.

- **Stored data rests on symmetric primitives only.** Everything the cloud stores, and the wraps of the account key,
  are protected by the four algorithms in [Primitives](#primitives): Argon2id, HKDF-SHA-256, HMAC-SHA-256 and
  AES-256-GCM. No RSA and no elliptic curve takes part in encrypting anything stored, nor in the keys that wrap the
  account key. Shared calendars use X25519 and Ed25519 only together with ML-KEM-768 and ML-DSA-65 (X-Wing for the
  grants, both halves for every signature), so both of a pair would have to fall. A break of RSA or of elliptic
  curves, by a quantum computer or otherwise, opens no stored calendar, and neither does a copy of the ciphertext
  taken today and kept for that day.
- **Quantum search.** Against Grover-style search the 256-bit keys keep about 128 bits. The Secret Key has 130 random
  bits: nominally about 65 bits of quantum search, each step a full Argon2id run at 64 MiB, and of use only together
  with the password. The Recovery Key has 260 bits.
- **Recorded traffic gives access, not plaintext.** The password, the Secret Key, the Recovery Key and the data keys
  never cross the network. `authKey`, the recovery `proof` and session values do. Recorded and decrypted later, they
  give access to the account and its ciphertext and could be used to delete it or to replace its recovery `verifier`,
  not to read calendars: `authKey` and the `KEK` are separate HKDF branches of `root`. One caveat: a captured
  `authKey` lets someone who later also gets the Secret Key (from a device or a printed Recovery Kit) test password
  guesses offline.
- **Key exchange.** The hosted edition negotiates the hybrid key exchange X25519MLKEM768 (TLS 1.3) with clients that
  offer it. Current browsers and Android's system WebView do, and so do the Android app's own connections, the ones
  made outside the WebView (through the bundled Conscrypt, in both editions); iOS does from version 26.
- **Certificates and app updates are classical.** Certificates are ECDSA or RSA everywhere today, as no public
  certificate authority issues post-quantum ones yet. Someone able to forge them could impersonate the service at
  connection time and, on the web, serve a changed app: the first limit under [Known limits](#known-limits). App
  updates rest on classical signatures too: the store's signing and Android's package signature.
- **A symmetric break has no second layer behind it.** AES-256-GCM is the only cipher. The envelope header carries a
  version and a suite byte, so a second suite can be introduced, and apps after 1.15.2 recognise key material of a
  suite they don't know: where nothing else opens, they answer "update required" instead of "wrong password". The rest
  isn't built: the account key isn't rotated and stored data isn't re-encrypted, and copies of old ciphertext, such as
  backups, would stay readable under the old suite. The format is ready for a second suite; the migration to one is not.
- **CalDAV accounts aren't end-to-end encrypted,** in either edition. Passwords and events go to the CalDAV server
  over TLS, so they depend on that server's TLS.
- **Sharing:** what a break of one or two of its primitives would open is listed under
  [Known limits](#known-limits), with the rest of its limits.

## Check it yourself

```sh
npm ci
npx vitest run src/lib/crypto
```

[`vectors.json`](../src/lib/crypto/vectors.json) holds fixed inputs (password, Secret Key, Recovery Key, account key,
`rowSalt`, context) and the exact expected outputs: derived keys, AAD, padded lengths and envelopes, plus malformed
envelopes that must be rejected. [`vectors.test.ts`](../src/lib/crypto/vectors.test.ts) checks the module against
them and against an independent reference implementation written with Node's own `crypto`.

Sharing has its own tests in [`share.test.ts`](../src/lib/crypto/share.test.ts): identities, cards, the safety number,
calendar keys, grants, rosters and author signatures, each with the changed, misdirected and malformed inputs that
must be refused, signatures with either half forged or swapped among them, the own tag and the own grant, and the
exact lengths of the largest documents. The `sharing` section of `vectors.json` fixes two identities (with the
ML-DSA seed and key and the account's own key) with their cards, their safety number, three key generations with
their working keys and row ids, one grant and one grant of the owner to itself (made with fixed randomness, ML-DSA's
included), one roster with its tag and one signature of each kind with the exact bytes that were signed;
`vectors.test.ts` checks the ML-DSA halves with Node's own ML-DSA (OpenSSL) as well.

[`kat.json`](../src/lib/crypto/kat.json), checked by [`kat.test.ts`](../src/lib/crypto/kat.test.ts), holds known-answer
tests of the post-quantum primitives: ML-DSA-65 against NIST's ACVP vectors (key generation, deterministic and hedged
signing with a context, and verification with every kind of failure), each case also checked with Node's ML-DSA, plus
fresh keys signed by each implementation and checked by the other; and X-Wing against the three test vectors of its
draft specification. The file says where each vector comes from. `kat.test.ts` also checks X-Wing against a second
implementation put together from Node's own parts (OpenSSL's ML-KEM-768 and X25519, SHA3-256, SHAKE256): the same key
pair from a seed, each side opening what the other sealed, the same implicit rejection of a changed ciphertext, and a
grant of `share.ts` opened with it.

[`compat.test.ts`](../src/lib/crypto/compat.test.ts) holds a frozen copy of the envelope of the hosted edition's
1.15.3, the last version before sharing, whose apps stay in use: an account's own values (generation 0, kinds 1 to 5)
are sealed byte for byte as 1.15.3 seals them and each version opens what the other sealed, every vector and reject
vector is judged alike, and 1.15.3 refuses a shared calendar's value (another generation) as a newer version's instead
of misreading it. [`share-order.test.ts`](../src/lib/crypto/share-order.test.ts) shows that a grant reaches
decapsulation only once both halves of the owner's signature hold. To run only these:

```sh
npx vitest run src/lib/crypto/share.test.ts src/lib/crypto/vectors.test.ts src/lib/crypto/kat.test.ts \
  src/lib/crypto/compat.test.ts src/lib/crypto/share-order.test.ts
```

Found a weakness? Please report it privately, as described in [SECURITY.md](../SECURITY.md).
