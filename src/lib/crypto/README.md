# `src/lib/crypto`: the hosted edition's end-to-end encryption

This folder is the client-side cryptography of the [hosted edition](https://calendar.patryk.pro) of Calendar CE, published
so that anyone can check how it encrypts data. The self-hosted edition doesn't call it, so it isn't part of the app bundle.

- **Specification:** [`docs/ENCRYPTION.md`](../../../docs/ENCRYPTION.md)
- **Test vectors:** [`vectors.json`](vectors.json), checked by [`vectors.test.ts`](vectors.test.ts) against an independent
  implementation on Node's `crypto`; known-answer tests of ML-DSA-65 and X-Wing in [`kat.json`](kat.json), checked by
  [`kat.test.ts`](kat.test.ts)
- **Run the tests:** `npx vitest run src/lib/crypto`

| File            | What it does                                                         |
| --------------- | -------------------------------------------------------------------- |
| `secrets.ts`    | Secret Key and Recovery Key: generate, parse, format                 |
| `kdf.ts`        | Argon2id + HKDF: password and Secret Key to sign-in secret and KEK    |
| `argon2.ts`, `kdf.worker.ts` | Argon2id (hash-wasm), off the main thread              |
| `keys.ts`       | Account key and the working keys cut from it, opaque row ids         |
| `envelope.ts`   | AES-256-GCM envelope with key commitment, context binding, padding, and the key generation of a shared calendar |
| `share.ts`      | Sharing a calendar between accounts (since 1.16): identity and card, safety number, calendar keys by generation, grants (envelope kind 6, and one nobody can open for a member held back from a new generation), rosters, author signatures; every signature is Ed25519 and ML-DSA-65 together. Tests in `share.test.ts` |
| `primitives.ts`, `encoding.ts` | HKDF, HMAC, SHA-256, constant-time compare; base64/hex/UTF-8 |

The protocol is shared with the hosted apps, so it can't change here on its own: a change to anything that alters the
bytes (and with it `vectors.json`) would no longer open existing data. Reports and reviews are very welcome; see
[SECURITY.md](../../../SECURITY.md).
