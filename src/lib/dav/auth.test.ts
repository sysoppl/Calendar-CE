import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { chosenDigest as proxyChosenDigest, parseChallenges as proxyChallenges } from '../../../server/davProxy.mjs';
import { basicAuth, chooseAuth, digestAuthorization, digestChallenge, forgetDavAuth, MAX_CHALLENGE_LENGTH, parseChallenges, readChallenges, requestTarget, type Challenge, type DigestChallenge } from './auth';

/** The parameters of an Authorization value, unquoted. */
function params(header: string): Record<string, string> {
  const [first] = parseChallenges(header);
  return Object.fromEntries(first.params);
}

function digest(header: string): DigestChallenge {
  const c = digestChallenge(parseChallenges(header)[0]);
  if (!c) throw new Error(`not a usable challenge: ${header}`);
  return c;
}

beforeEach(() => forgetDavAuth());

describe('digestAuthorization', () => {
  it('answers the RFC 2617 §3.5 example', async () => {
    const challenge = digest('Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"');
    const header = await digestAuthorization({ credentials: { username: 'Mufasa', password: 'Circle Of Life' }, method: 'GET', uri: '/dir/index.html', challenge, nc: 1, cnonce: '0a4f113b' });
    expect(params(header)).toEqual({
      username: 'Mufasa',
      realm: 'testrealm@host.com',
      nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093',
      uri: '/dir/index.html',
      algorithm: 'MD5',
      response: '6629fae49393a05397450978507c4ef1',
      opaque: '5ccc069c403ebaf9f0171e9517f40e41',
      qop: 'auth',
      nc: '00000001',
      cnonce: '0a4f113b',
    });
    // RFC 7616 §3.4: algorithm, qop and nc are tokens, never quoted.
    expect(header).toMatch(/algorithm=MD5, /);
    expect(header).toMatch(/qop=auth, nc=00000001, /);
  });

  const rfc7616 = 'realm="http-auth@example.org", qop="auth, auth-int", nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"';
  const mufasa = { username: 'Mufasa', password: 'Circle of Life' };
  const cnonce = 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ';

  // The example's password as its hashes were made: "of" in lower case (erratum 4495 notwithstanding).
  it('answers the RFC 7616 §3.9.1 example with MD5 and with SHA-256', async () => {
    const md5 = await digestAuthorization({ credentials: mufasa, method: 'GET', uri: '/dir/index.html', challenge: digest(`Digest ${rfc7616}, algorithm=MD5`), nc: 1, cnonce });
    expect(params(md5).response).toBe('8ca523f5e9506fed4657c9700eebdbec');
    const sha256 = await digestAuthorization({ credentials: mufasa, method: 'GET', uri: '/dir/index.html', challenge: digest(`Digest ${rfc7616}, algorithm=SHA-256`), nc: 1, cnonce });
    expect(params(sha256)).toMatchObject({ algorithm: 'SHA-256', response: '753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1', opaque: 'FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS' });
  });

  it('answers the RFC 7616 §3.9.2 example: SHA-512-256, a hashed user name, UTF-8', async () => {
    const challenge = digest('Digest realm="api@example.org", qop="auth", algorithm=SHA-512-256, nonce="5TsQWLVdgBdmrQ0XsxbDODV+57QdFR34I9HAbC/RVvkK", opaque="HRPCssKJSGjCrkzDg8OhwpzCiGPChXYjwrI2QmXDnsOS", charset=UTF-8, userhash=true');
    const header = await digestAuthorization({
      credentials: { username: 'Jäsøn Doe', password: 'Secret, or not?' },
      method: 'GET',
      uri: '/doe.json',
      challenge,
      nc: 1,
      cnonce: 'NTg6RKcb9boFIAS3KrFK9BGeh+iDa/sm6jUMp2wds69v',
    });
    // The values of erratum 4897: the RFC's own were made with a SHA-512/256 other than FIPS 180-4 §6.7's.
    expect(params(header)).toMatchObject({
      username: '793263caabb707a56211940d90411ea4a575adeccb7e360aeb624ed06ece9b0b',
      response: '3798d4131c277846293534c3edc11bd8a5e4cdcbff78b05db9d95eeb1cec68a5',
      algorithm: 'SHA-512-256',
      userhash: 'true',
    });
  });

  it('normalises to NFC only when the server says charset=UTF-8', async () => {
    const composed = { username: 'Jäsøn Doe', password: 'Secret, or not?' };
    const decomposed = { username: 'Jäsøn Doe', password: 'Secret, or not?' };
    const run = (header: string, credentials: typeof composed) =>
      digestAuthorization({ credentials, method: 'GET', uri: '/doe.json', challenge: digest(header), nc: 1, cnonce: 'x' }).then((h) => params(h).response);
    const utf8 = 'Digest realm="api@example.org", qop="auth", algorithm=SHA-256, nonce="n", charset=UTF-8';
    expect(await run(utf8, decomposed)).toBe(await run(utf8, composed));
    const plain = 'Digest realm="api@example.org", qop="auth", algorithm=SHA-256, nonce="n"';
    expect(await run(plain, decomposed)).not.toBe(await run(plain, composed));
  });

  it('answers the RFC 2069 form, without qop', async () => {
    // RFC 2069 §2.4: the response is MD5(MD5(A1):nonce:MD5(A2)); the example's printed value is a known misprint.
    const header = await digestAuthorization({
      credentials: { username: 'Mufasa', password: 'CircleOfLife' },
      method: 'GET',
      uri: '/dir/index.html',
      challenge: digest('Digest realm="testrealm@host.com", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"'),
      nc: 1,
      cnonce: 'unused',
    });
    expect(params(header).response).toBe('1949323746fe6a43ef61f9606e7febea');
    expect(header).not.toMatch(/qop|nc=|cnonce/);
  });

  it('answers every -sess algorithm as RFC 7616 §3.4.2 says, checked against hashes made here', async () => {
    // No published vectors for -sess: the expected answers come from node:crypto, not from the code under test.
    const nonce = '7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v';
    for (const [algorithm, name] of [
      ['MD5', 'md5'],
      ['SHA-256', 'sha256'],
      ['SHA-512-256', 'sha512-256'],
    ] as const) {
      const H = (text: string) => createHash(name).update(text, 'utf8').digest('hex');
      const ha1 = H(`${H('Mufasa:http-auth@example.org:Circle of Life')}:${nonce}:${cnonce}`);
      const ha2 = H('GET:/dir/index.html');
      const expected = H(`${ha1}:${nonce}:00000001:${cnonce}:auth:${ha2}`);
      const header = await digestAuthorization({ credentials: mufasa, method: 'GET', uri: '/dir/index.html', challenge: digest(`Digest ${rfc7616}, algorithm=${algorithm}-sess`), nc: 1, cnonce });
      expect(params(header), algorithm).toMatchObject({ algorithm: `${algorithm}-sess`, response: expected, cnonce, nc: '00000001', qop: 'auth' });
    }
  });

  it('quotes user names with quotes, backslashes and letters beyond ASCII, as bytes', async () => {
    const challenge = digest('Digest realm="r", qop="auth", nonce="n"');
    const header = await digestAuthorization({ credentials: { username: 'a"b\\cł', password: 'p' }, method: 'GET', uri: '/', challenge, nc: 1, cnonce: 'c' });
    // fetch() sends a value one byte per character: ł is UTF-8 C5 82.
    expect(header).toContain('username="a\\"b\\\\cÅ\u0082"');
    expect(params(header).username).toBe('a"b\\cÅ\u0082');
    // A control character cannot be quoted: RFC 8187 text instead.
    const tab = await digestAuthorization({ credentials: { username: 'a\nb', password: 'p' }, method: 'GET', uri: '/', challenge, nc: 1, cnonce: 'c' });
    expect(tab).toContain("username*=UTF-8''a%0Ab");
    expect(tab).not.toMatch(/[\r\n]/);
  });

  it('takes the realm and nonce as the bytes the server sent', async () => {
    // "Kalendarz Józefa" as UTF-8, the way fetch() hands it over, and as text a native layer decoded.
    const bytes = 'Digest realm="Kalendarz JÃ³zefa", qop="auth", nonce="n"';
    const text = 'Digest realm="Kalendarz Józefa", qop="auth", nonce="n"';
    const run = (h: string) => digestAuthorization({ credentials: { username: 'u', password: 'p' }, method: 'GET', uri: '/', challenge: digest(h), nc: 1, cnonce: 'c' }).then((v) => params(v).response);
    // Józefa with only Latin-1 characters reads as bytes; text with ł could not, and is read as UTF-8.
    expect(await run(bytes)).not.toBe(await run(text));
    const polish = await run('Digest realm="Ł", qop="auth", nonce="n"');
    expect(polish).toBe(await run('Digest realm="Å\u0081", qop="auth", nonce="n"'));
  });

  it('counts nc in eight hex digits', async () => {
    const header = await digestAuthorization({ credentials: mufasa, method: 'GET', uri: '/', challenge: digest(`Digest ${rfc7616}`), nc: 0x1a, cnonce });
    expect(params(header).nc).toBe('0000001a');
  });
});

describe('basicAuth', () => {
  it('sends the user name and password as UTF-8', () => {
    expect(basicAuth('Aladdin', 'open sesame')).toBe('Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==');
    expect(basicAuth('test', '123£')).toBe('Basic dGVzdDoxMjPCow==');
  });
});

describe('requestTarget', () => {
  it('is the path and query, as sent', () => {
    expect(requestTarget('https://dav.example.com/cal/a%20b.ics?x=1#frag')).toBe('/cal/a%20b.ics?x=1');
    expect(requestTarget('https://dav.example.com')).toBe('/');
  });
});

describe('parseChallenges', () => {
  const schemes = (h: string) => parseChallenges(h).map((c) => c.scheme);

  it('reads several challenges in one value, with commas inside quoted strings', () => {
    const list = parseChallenges('Newauth realm="apps", type=1, title="Login to \\"apps\\", ok", Basic realm="simple"');
    expect(list.map((c) => c.scheme)).toEqual(['newauth', 'basic']);
    expect(Object.fromEntries(list[0].params)).toEqual({ realm: 'apps', type: '1', title: 'Login to "apps", ok' });
    expect(list[1].params.get('realm')).toBe('simple');
  });

  it('reads header lines joined with ", " and the token68 of other schemes', () => {
    const list = parseChallenges('Negotiate, NTLM abc+/d==, Bearer realm="x", error="invalid_token", Digest realm="BaikalDAV",qop="auth",nonce="69f0a1",opaque="f0e1"');
    expect(list.map((c) => [c.scheme, c.token68])).toEqual([
      ['negotiate', undefined],
      ['ntlm', 'abc+/d=='],
      ['bearer', undefined],
      ['digest', undefined],
    ]);
    expect(list[3].params.get('nonce')).toBe('69f0a1');
    expect(list[2].params.get('error')).toBe('invalid_token');
  });

  it('takes scheme and parameter names in any case, and spaces around "="', () => {
    const [c] = parseChallenges('DIGEST Realm = "r" , NONCE=abc ,Algorithm=sha-256');
    expect(c.scheme).toBe('digest');
    expect(Object.fromEntries(c.params)).toEqual({ realm: 'r', nonce: 'abc', algorithm: 'sha-256' });
  });

  it('keeps what came before a challenge that does not read right, and drops that one', () => {
    expect(schemes('Basic realm="a", Digest realm="b", nonce="unterminated')).toEqual(['basic']);
    expect(schemes('Basic realm="a", Digest realm="b", qop=')).toEqual(['basic']);
    expect(schemes('Basic realm="a", Digest realm="b", realm="c", nonce="n"')).toEqual(['basic']);
    expect(schemes('Basic realm="a", Digest realm="b\u0001", nonce="n"')).toEqual(['basic']);
    expect(schemes('=x')).toEqual([]);
    expect(schemes('')).toEqual([]);
    expect(parseChallenges(undefined)).toEqual([]);
  });

  it('ignores parameters it does not know and empty list elements', () => {
    const [c] = parseChallenges(' , Digest realm="r", , nonce="n", domain="/a /b", foo=bar,,');
    expect(Object.fromEntries(c.params)).toEqual({ realm: 'r', nonce: 'n', domain: '/a /b', foo: 'bar' });
  });

  it('bounds what a hostile server can send', () => {
    // Over the length limit: nothing at all.
    expect(parseChallenges(`Digest realm="r", nonce="${'n'.repeat(MAX_CHALLENGE_LENGTH)}"`)).toEqual([]);
    // A value over 1 KiB ends the list.
    expect(schemes(`Basic realm="a", Digest realm="r", nonce="${'n'.repeat(1100)}"`)).toEqual(['basic']);
    // Too many parameters or challenges.
    const many = Array.from({ length: 40 }, (_, i) => `p${i}=v`).join(', ');
    expect(parseChallenges(`Digest ${many}`)).toEqual([]);
    expect(parseChallenges(Array.from({ length: 40 }, () => 'Basic realm="x"').join(', '))).toHaveLength(16);
  });

  it('takes linear time on input built to make a parser backtrack', () => {
    const inputs = [
      `Digest ${'a='.repeat(4000)}`,
      `Digest realm="${'\\'.repeat(4000)}`,
      `${'Basic, '.repeat(1100)}`,
      `Digest ${'x '.repeat(4000)}`,
      `Digest realm=${'"'.repeat(8000)}`,
      `${','.repeat(8000)}`,
    ];
    const start = performance.now();
    for (let round = 0; round < 50; round++) for (const input of inputs) parseChallenges(input);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('digestChallenge', () => {
  const one = (h: string) => digestChallenge(parseChallenges(h)[0]);

  it('reads algorithm, qop, stale, charset and userhash', () => {
    expect(one('Digest realm="r", nonce="n", qop="auth-int, auth", algorithm=SHA-256-sess, stale=TRUE, charset=utf-8, userhash=true, opaque="o"')).toEqual({
      realm: 'r',
      nonce: 'n',
      opaque: 'o',
      algorithm: 'SHA-256',
      sess: true,
      qop: 'auth',
      stale: true,
      utf8: true,
      userhash: true,
    });
    expect(one('Digest realm="r", nonce="n"')).toMatchObject({ algorithm: 'MD5', sess: false, qop: undefined, stale: false, utf8: false, userhash: false });
  });

  it('refuses what it cannot answer', () => {
    // An algorithm name that is a property of every object finds nothing.
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) expect(one(`Digest realm="r", nonce="n", qop="auth", algorithm=${name}`), name).toBeUndefined();
    // Bytes a native layer could not hand over unchanged (U+FFFD, or its UTF-8 bytes one per character).
    expect(one('Digest realm="Kalendarz J\uFFFDzefa", nonce="n", qop="auth"')).toBeUndefined();
    expect(one('Digest realm="Kalendarz J\u00EF\u00BF\u00BDzefa", nonce="n", qop="auth"')).toBeUndefined();
    expect(one('Digest realm="r", nonce="n", opaque="\uFFFD", qop="auth"')).toBeUndefined();
    expect(one('Digest realm="r", nonce="n", qop="auth-int"')).toBeUndefined();
    expect(one('Digest realm="r", nonce="n", algorithm=SHA-512')).toBeUndefined();
    expect(one('Digest realm="r", nonce="n", algorithm=MD5-sess')).toBeUndefined();
    expect(one('Digest realm="r", qop="auth"')).toBeUndefined();
    expect(one('Digest nonce="n", qop="auth"')).toBeUndefined();
    expect(one('Basic realm="r"')).toBeUndefined();
  });
});

describe('chooseAuth', () => {
  const pick = (h: string) => {
    const { challenges, complete } = readChallenges(h);
    const choice = chooseAuth(challenges, complete);
    if (!choice) return choice;
    return choice.scheme === 'digest' ? `${choice.challenge.algorithm}${choice.challenge.qop ? '' : ' legacy'}` : `basic ${choice.realm}`;
  };

  it('takes the strongest it can answer, Digest before Basic', () => {
    expect(pick('Basic realm="r", Digest realm="r", nonce="n", qop="auth"')).toBe('MD5');
    expect(pick('Digest realm="r", nonce="n", qop="auth", Digest realm="r", nonce="n", qop="auth", algorithm=SHA-512-256, Digest realm="r", nonce="n", algorithm=SHA-256, qop="auth"')).toBe('SHA-512-256');
    expect(pick('Digest realm="r", nonce="n", Digest realm="r", nonce="m", qop="auth"')).toBe('MD5');
    expect(pick('Digest realm="r", nonce="n"')).toBe('MD5 legacy');
    expect(pick('Basic realm="Radicale"')).toBe('basic Radicale');
    expect(pick('Basic')).toBe('basic ');
  });

  it('answers nothing it cannot read or answer, and never Basic from a header that did not read right', () => {
    for (const h of ['Negotiate', 'NTLM', 'Bearer realm="x"', 'Digest realm="r", nonce="n", qop="auth-int"', 'Digest realm="r", nonce="n", algorithm=SHA3-256', '']) {
      expect(pick(h), h).toBeUndefined();
    }
    // What did not read might have been a Digest challenge.
    for (const h of ['Basic realm="r", Digest realm="unterminated', 'Basic realm="r", Digest realm="a", realm="b", nonce="n"', `Basic realm="r", Digest nonce="${'n'.repeat(MAX_CHALLENGE_LENGTH)}"`]) {
      expect(pick(h), h.slice(0, 50)).toBeUndefined();
    }
    // A Digest challenge that lost bytes on the way (U+FFFD, or its UTF-8 bytes) is not read right either.
    expect(pick('Basic realm="r", Digest realm="Kalendarz J\uFFFDzefa", nonce="n", qop="auth"')).toBeUndefined();
    expect(pick('Digest realm="Kalendarz J\u00EF\u00BF\u00BDzefa", nonce="n", qop="auth", Basic realm="r"')).toBeUndefined();
    // A Digest variant the app cannot answer next to Basic: Basic, read right and offered.
    expect(pick('Digest realm="r", nonce="n", qop="auth-int", Basic realm="r"')).toBe('basic r');
    expect(chooseAuth([{ scheme: 'basic', params: new Map() } satisfies Challenge])).toEqual({ scheme: 'basic', realm: '' });
  });
});

describe('readChallenges', () => {
  it('says whether all of the header read right', () => {
    expect(readChallenges('Basic realm="r", Negotiate abc==, , Digest realm="d", nonce="n"').complete).toBe(true);
    expect(readChallenges(undefined)).toEqual({ challenges: [], complete: true });
    expect(readChallenges('Basic realm="r", Digest realm="unterminated')).toMatchObject({ complete: false, challenges: [{ scheme: 'basic' }] });
    expect(readChallenges(`Digest realm="r", nonce="${'n'.repeat(MAX_CHALLENGE_LENGTH)}"`)).toEqual({ challenges: [], complete: false });
    expect(readChallenges(Array.from({ length: 16 }, () => 'Basic realm="x"').join(', ')).complete).toBe(true);
    expect(readChallenges(Array.from({ length: 17 }, () => 'Basic realm="x"').join(', ')).complete).toBe(false);
  });
});

describe('the proxy\'s challenge parser', () => {
  // server/davProxy.mjs reads `stale` with a copy of the parser in plain JS: both must read the same.
  it('reads challenges as the app reads them', () => {
    const shape = (list: { scheme: string; params: Map<string, string>; token68?: string }[]) => list.map((c) => [c.scheme, [...c.params], c.token68 ?? null]);
    const headers = [
      undefined,
      '',
      'Basic realm="dav"',
      'Digest realm="BaikalDAV",qop="auth",nonce="69f0",opaque="ab", Basic realm="BaikalDAV"',
      'Digest realm="x, stale=true", qop="auth", nonce="n", stale=TRUE',
      'Negotiate abc==, NTLM, Bearer realm="api", error="invalid_token"',
      'Basic realm="r", stale=true, Digest realm="r", nonce="n"',
      'Digest realm="unterminated',
      'Digest realm="a", realm="b", nonce="n"',
      'Digest realm = "spaced" , nonce=token, , ,Basic',
      'Digest realm="esc\\"aped\\\\", nonce="n"',
      `Digest realm="${'r'.repeat(1100)}", nonce="n"`,
      `Digest nonce="${'n'.repeat(5000)}"`,
      `Digest realm="r", nonce="${'n'.repeat(9000)}"`,
      'a, '.repeat(40),
      '=',
      'Digest realm="ctl\u0001", nonce="n"',
      'Kerberos realm=r, , Digest  realm="Kalendarz J\u00c3\u00b3zefa", nonce="n"',
    ];
    for (const header of headers) expect(shape(proxyChallenges(header)), String(header).slice(0, 60)).toEqual(shape(parseChallenges(header)));
  });

  // The proxy does not count a 401 whose stale=true is in the challenge the client signs again for: it must pick the same one.
  it('goes by the stale parameter of the Digest challenge the client chooses', () => {
    const headers = [
      'Digest realm="r", qop="auth", nonce="a", stale=true, Digest realm="r", qop="auth", nonce="b", algorithm=SHA-256',
      'Digest realm="r", qop="auth", nonce="a", Digest realm="r", qop="auth", nonce="b", algorithm=SHA-512-256-sess, stale=true',
      'Digest realm="r", nonce="a", algorithm=SHA-256, stale=true, Digest realm="r", qop="auth", nonce="b", algorithm=SHA-256',
      'Digest realm="r", qop="auth-int", nonce="a", algorithm=SHA-512-256, stale=true, Digest realm="r", qop="auth", nonce="b"',
      'Digest realm="r", nonce="a", algorithm=MD5-sess, stale=true, Digest realm="r", nonce="b"',
      'Digest realm="r\u00ef\u00bf\u00bd", qop="auth", nonce="a", algorithm=SHA-256, stale=true, Digest realm="r", qop="auth", nonce="b"',
      'Digest realm="r", qop="auth", nonce="", algorithm=SHA-256, stale=true, Digest realm="r", qop="auth", nonce="b", stale=true',
      'Digest realm="r", qop="auth", nonce="a", algorithm=SHA-1, stale=true, Basic realm="r"',
      'Basic realm="r", stale=true',
      'Digest realm="r", qop="auth", nonce="a", stale=true, Digest realm="r", qop="auth", nonce="b", stale=false',
    ];
    for (const header of headers) {
      const client = chooseAuth(parseChallenges(header));
      const proxy = proxyChosenDigest(header);
      expect(proxy?.params.get('nonce'), header).toBe(client?.scheme === 'digest' ? client.challenge.nonce : undefined);
      expect(proxy?.params.get('stale')?.toLowerCase() === 'true', header).toBe(client?.scheme === 'digest' && client.challenge.stale);
    }
  });
});
