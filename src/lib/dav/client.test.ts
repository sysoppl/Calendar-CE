// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '@/store/settings';
import { basicAuth, DavAuthRefused, directory, forgetDavAuth, MAX_CHALLENGE_LENGTH, normalPath, parseChallenges } from './auth';
import { CalDavClient, normalizeColor, siteOf, summarizeError } from './client';
import type { DavRequest, Transport } from './transport';
import { parseMultistatus } from './xml';

// What one test learns about a server's sign-in does not carry over to the next.
beforeEach(() => forgetDavAuth());

type Handler = (req: DavRequest) => { status: number; body?: string; headers?: Record<string, string> } | undefined;

function mockTransport(handlers: Handler[]): { transport: Transport; log: DavRequest[] } {
  const log: DavRequest[] = [];
  const transport: Transport = async (req) => {
    log.push(req);
    for (const h of handlers) {
      const r = h(req);
      if (r) {
        const headers = new Headers(r.headers);
        return { status: r.status, headers, body: r.body ?? '', location: headers.get('location') ?? undefined, authenticate: headers.get('www-authenticate') ?? undefined };
      }
    }
    return { status: 404, headers: new Headers(), body: '' };
  };
  return { transport, log };
}

const ms = (inner: string) =>
  `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/">${inner}</d:multistatus>`;

describe('parseMultistatus', () => {
  it('parses propstats and statuses', () => {
    const res = parseMultistatus(
      ms(`<d:response><d:href>/cal/a.ics</d:href>
        <d:propstat><d:prop><d:getetag>"1"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
        <d:propstat><d:prop><d:displayname/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>
      </d:response><d:sync-token>tok-2</d:sync-token>`),
    );
    expect(res.responses).toHaveLength(1);
    expect(res.responses[0].propstats.map((p) => p.status)).toEqual([200, 404]);
    expect(res.syncToken).toBe('tok-2');
  });

  it('rejects non-multistatus documents', () => {
    expect(() => parseMultistatus('<x/>')).toThrow();
  });
});

describe('normalizeColor', () => {
  it('drops the alpha channel Apple clients append', () => {
    expect(normalizeColor('#FF8800FF')).toBe('#ff8800');
    expect(normalizeColor('#123456')).toBe('#123456');
    expect(normalizeColor('red')).toBeUndefined();
  });
});

describe('redirects', () => {
  const client = (handlers: Handler[]) => {
    const { transport, log } = mockTransport(handlers);
    return { client: new CalDavClient(transport, { username: 'a', password: 'b' }), log };
  };

  it('never carries credentials from https to http', async () => {
    const { client: c, log } = client([() => ({ status: 302, headers: { location: 'http://dav.example.com/dav/' } })]);
    await expect(c.request('PROPFIND', 'https://dav.example.com/')).rejects.toThrow(/unencrypted/);
    expect(log).toHaveLength(1);
  });

  it('refuses non-http redirect targets', async () => {
    const { client: c, log } = client([() => ({ status: 302, headers: { location: 'file:///etc/passwd' } })]);
    await expect(c.request('GET', 'https://dav.example.com/')).rejects.toThrow(/unsupported/);
    expect(log).toHaveLength(1);
  });

  it('follows upgrades and same-scheme redirects', async () => {
    const { client: c, log } = client([
      (req) => (req.url === 'http://dav.example.com/' ? { status: 301, headers: { location: 'https://dav.example.com/' } } : undefined),
      (req) => (req.url === 'https://dav.example.com/' ? { status: 200, body: 'ok' } : undefined),
    ]);
    expect((await c.request('GET', 'http://dav.example.com/')).body).toBe('ok');
    expect(log).toHaveLength(2);
    expect(log[1].headers?.Authorization).toMatch(/^Basic /);
  });

  it('never repeats a request with the password at another origin', async () => {
    for (const target of ['https://evil.example.net/dav/', 'https://other.example.com/', 'https://dav.example.com:8443/', 'http://dav.example.com:8080/']) {
      const from = target.startsWith('http://') ? 'http://dav.example.com/' : 'https://dav.example.com/';
      const { client: c, log } = client([(req) => (req.url === from ? { status: 302, headers: { location: target } } : { status: 200, body: 'leaked' })]);
      await expect(c.request('PROPFIND', from), target).rejects.toThrow(/redirected to .*not sent to another address/);
      // The only request made is the one to the server the user named.
      expect(log.map((r) => r.url), target).toEqual([from]);
    }
  });

  it('does not treat a port change as an upgrade of the same server', async () => {
    const { client: c, log } = client([() => ({ status: 301, headers: { location: 'https://dav.example.com:8443/' } })]);
    await expect(c.request('GET', 'http://dav.example.com:8080/')).rejects.toThrow(/redirected to dav\.example\.com:8443/);
    expect(log).toHaveLength(1);
  });

  it('names the other server when discovery is sent elsewhere', async () => {
    const { client: c, log } = client([() => ({ status: 301, headers: { location: 'https://caldav.provider.example/' } })]);
    await expect(c.discover('example.com')).rejects.toThrow(/caldav\.provider\.example/);
    expect(log.every((r) => new URL(r.url).host === 'example.com')).toBe(true);
  });

  it('rejects server addresses that are not http(s)', async () => {
    const { client: c, log } = client([]);
    await expect(c.discover('ftp://dav.example.com/')).rejects.toThrow(/http/);
    expect(log).toHaveLength(0);
  });
});

describe('CalDavClient', () => {
  const principalHandler: Handler = (req) => {
    if (req.method === 'PROPFIND' && req.body?.includes('current-user-principal')) {
      if (req.url === 'https://dav.example.com/.well-known/caldav') {
        return { status: 301, headers: { location: '/dav/' } };
      }
      if (req.url === 'https://dav.example.com/dav/') {
        return {
          status: 207,
          body: ms(`<d:response><d:href>/dav/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/dav/principals/alice/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`),
        };
      }
      return { status: 404 };
    }
    if (req.method === 'PROPFIND' && req.body?.includes('calendar-home-set')) {
      return {
        status: 207,
        body: ms(`<d:response><d:href>/dav/principals/alice/</d:href><d:propstat><d:prop>
          <c:calendar-home-set><d:href>/dav/calendars/alice/</d:href></c:calendar-home-set>
          <d:displayname>Alice</d:displayname>
          <c:calendar-user-address-set><d:href>mailto:alice@example.com</d:href><d:href>/dav/principals/alice/</d:href></c:calendar-user-address-set>
        </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`),
      };
    }
    return undefined;
  };

  it('discovers principal and home via .well-known redirect and keeps auth', async () => {
    const { transport, log } = mockTransport([principalHandler]);
    const client = new CalDavClient(transport, { username: 'alice', password: 'zażółć' });
    const info = await client.discover('dav.example.com');
    expect(info).toEqual({
      principalUrl: 'https://dav.example.com/dav/principals/alice/',
      homeUrl: 'https://dav.example.com/dav/calendars/alice/',
      displayName: 'Alice',
      email: 'alice@example.com',
    });
    expect(log.every((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(true);
  });

  it('lists calendars with components, colors and privileges', async () => {
    const { transport } = mockTransport([
      () => ({
        status: 207,
        body: ms(`
          <d:response><d:href>/dav/calendars/alice/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
          <d:response><d:href>/dav/calendars/alice/work/</d:href><d:propstat><d:prop>
            <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
            <d:displayname>Work</d:displayname>
            <ic:calendar-color>#069C8DFF</ic:calendar-color>
            <cs:getctag>ctag-1</cs:getctag>
            <c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>
            <d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>
          </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
          <d:response><d:href>/dav/calendars/alice/todo/</d:href><d:propstat><d:prop>
            <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
            <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>
            <d:current-user-privilege-set><d:privilege><d:all/></d:privilege></d:current-user-privilege-set>
          </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`),
      }),
    ]);
    const client = new CalDavClient(transport, { username: 'a', password: 'b' });
    const cals = await client.listCalendars('https://dav.example.com/dav/calendars/alice/');
    expect(cals).toHaveLength(2);
    expect(cals[0]).toMatchObject({ displayName: 'Work', color: '#069c8d', components: ['VEVENT'], readOnly: true, ctag: 'ctag-1' });
    expect(cals[1]).toMatchObject({ displayName: 'todo', components: ['VTODO'], readOnly: false });
  });

  it('lists objects excluding the collection itself', async () => {
    const { transport } = mockTransport([
      () => ({
        status: 207,
        body: ms(`
          <d:response><d:href>/cal/work/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:getetag>"c"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
          <d:response><d:href>/cal/work/a.ics</d:href><d:propstat><d:prop><d:resourcetype/><d:getetag>"1"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`),
      }),
    ]);
    const client = new CalDavClient(transport, { username: 'a', password: 'b' });
    expect(await client.listObjects('https://x.test/cal/work')).toEqual([{ url: 'https://x.test/cal/work/a.ics', etag: '"1"' }]);
  });

  it('uses If-None-Match for creates and If-Match for updates', async () => {
    const { transport, log } = mockTransport([() => ({ status: 201, headers: { etag: '"new"' } })]);
    const client = new CalDavClient(transport, { username: 'a', password: 'b' });
    expect(await client.putObject('https://x.test/c/1.ics', 'BEGIN:VCALENDAR')).toBe('"new"');
    await client.putObject('https://x.test/c/1.ics', 'BEGIN:VCALENDAR', 'update', '"old"');
    expect(log[0].headers?.['If-None-Match']).toBe('*');
    expect(log[1].headers?.['If-Match']).toBe('"old"');
    expect(log[1].headers?.['If-None-Match']).toBeUndefined();
  });

  it('updates an object the server gave no etag for without a precondition', async () => {
    // "If-None-Match: *" here would fail for ever: the object exists.
    const { transport, log } = mockTransport([() => ({ status: 204 })]);
    const client = new CalDavClient(transport, { username: 'a', password: 'b' });
    await client.putObject('https://x.test/c/1.ics', 'BEGIN:VCALENDAR', 'update');
    expect(log[0].headers?.['If-None-Match']).toBeUndefined();
    expect(log[0].headers?.['If-Match']).toBeUndefined();
  });

  it("words a refused save from the start of the server's answer, fast whatever the answer is", async () => {
    // Tag stripping is quadratic on a run of '<' without '>': a 400 KB answer took minutes.
    const { transport } = mockTransport([() => ({ status: 507, body: '<'.repeat(400_000) })]);
    const client = new CalDavClient(transport, { username: 'a', password: 'b' });
    const started = performance.now();
    const err = await client.putObject('https://x.test/c/1.ics', 'x').catch((e: Error) => e);
    expect(performance.now() - started).toBeLessThan(500);
    expect((err as Error).message).toContain('507');
    expect(summarizeError(`<html><body><h1>Quota</h1> exceeded</body></html>${'<'.repeat(400_000)}`)).toBe(`Quota exceeded ${'<'.repeat(200)}`.slice(0, 160));
    expect(summarizeError('')).toBe('no details');
  });

  it('reports a conflict on 412', async () => {
    const { transport } = mockTransport([() => ({ status: 412 })]);
    const client = new CalDavClient(transport, { username: 'a', password: 'b' });
    await expect(client.putObject('https://x.test/c/1.ics', 'x', 'update', '"e"')).rejects.toMatchObject({ status: 412 });
  });

  it('parses sync-collection changes and deletions', async () => {
    const { transport } = mockTransport([
      () => ({
        status: 207,
        body: ms(`
          <d:response><d:href>/c/a.ics</d:href><d:propstat><d:prop><d:getetag>"2"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
          <d:response><d:href>/c/b.ics</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>
          <d:sync-token>t2</d:sync-token>`),
      }),
    ]);
    const client = new CalDavClient(transport, { username: 'a', password: 'b' });
    expect(await client.syncCollection('https://x.test/c/', 't1')).toEqual({
      changed: [{ url: 'https://x.test/c/a.ics', etag: '"2"' }],
      deleted: ['https://x.test/c/b.ics'],
      syncToken: 't2',
    });
  });
});

describe('canonicalHref', () => {
  it('treats encoded and unencoded reserved characters alike without double encoding', async () => {
    const { canonicalHref } = await import('./xml');
    expect(canonicalHref('/cal/x-1%40calendar.example.org.ics')).toBe('/cal/x-1@calendar.example.org.ics');
    expect(canonicalHref('/cal/x-1@calendar.example.org.ics')).toBe('/cal/x-1@calendar.example.org.ics');
    expect(canonicalHref('/cal/a b%20c.ics')).toBe('/cal/a%20b%20c.ics');
    expect(canonicalHref('/cal/zaż%C3%B3łć.ics')).toBe('/cal/za%C5%BC%C3%B3%C5%82%C4%87.ics');
    expect(canonicalHref('https://h.test:8443/dav/%7Euser/')).toBe('https://h.test:8443/dav/~user/');
  });

  it('leaves the host of an absolute URL alone', async () => {
    const { canonicalHref } = await import('./xml');
    expect(canonicalHref('http://[::1]:5232/alice/cal/a%40b.ics')).toBe('http://[::1]:5232/alice/cal/a@b.ics');
    expect(canonicalHref('https://[2001:db8::1]/dav/')).toBe('https://[2001:db8::1]/dav/');
    expect(new URL(canonicalHref('http://[::1]:5232/alice/')).hostname).toBe('[::1]');
  });
});

// Every request carries the password, so an address a server names in an
// answer gets the same checks as a redirect.
describe('addresses in answers', () => {
  const principalAt = (home: string): Handler => (req) => {
    if (req.body?.includes('current-user-principal')) {
      return { status: 207, body: ms(`<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/principals/alice/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`) };
    }
    if (req.body?.includes('calendar-home-set')) {
      return { status: 207, body: ms(`<d:response><d:href>/principals/alice/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>${home}</d:href></c:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`) };
    }
    return undefined;
  };

  it('refuses an http calendar home named by an https server', async () => {
    const { transport, log } = mockTransport([principalAt('http://dav.example.com/cal/alice/')]);
    const client = new CalDavClient(transport, { username: 'alice', password: 'S3cret!' });
    await expect(client.discover('https://dav.example.com/')).rejects.toThrow(/unencrypted \(http\) address .* not sent there/);
    expect(log.every((r) => r.url.startsWith('https://dav.example.com/'))).toBe(true);
  });

  it('refuses a calendar home that is not http(s)', async () => {
    const { transport } = mockTransport([principalAt('javascript:alert(1)')]);
    const client = new CalDavClient(transport, { username: 'alice', password: 'S3cret!' });
    await expect(client.discover('https://dav.example.com/')).rejects.toThrow(/cannot be used/);
  });

  it('accepts a calendar home on another https host, as some providers use', async () => {
    const { transport } = mockTransport([principalAt('https://p07-caldav.example.com/123/calendars/')]);
    const client = new CalDavClient(transport, { username: 'alice', password: 'S3cret!' });
    expect(await client.discover('https://dav.example.com/')).toMatchObject({ homeUrl: 'https://p07-caldav.example.com/123/calendars/' });
  });

  it('refuses a calendar home or a principal on another site, and sends the password no further', async () => {
    for (const handler of [
      principalAt('https://caldav.attacker.example/alice/'),
      // The principal named elsewhere.
      (req: DavRequest) =>
        req.body?.includes('current-user-principal')
          ? { status: 207, body: ms(`<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>https://example.net/principals/alice/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`) }
          : undefined,
    ]) {
      const { transport, log } = mockTransport([handler]);
      const client = new CalDavClient(transport, { username: 'alice', password: 'S3cret!' });
      await expect(client.discover('https://dav.example.com/')).rejects.toThrow(/password is not sent to another address/);
      expect(log.every((r) => new URL(r.url).hostname === 'dav.example.com')).toBe(true);
    }
  });

  it('accepts a home on another host of the same site under a country\'s second level', async () => {
    const { transport } = mockTransport([principalAt('https://calendars.example.co.uk/alice/')]);
    const client = new CalDavClient(transport, { username: 'alice', password: 'S3cret!' });
    expect(await client.discover('https://dav.example.co.uk/')).toMatchObject({ homeUrl: 'https://calendars.example.co.uk/alice/' });
    const other = mockTransport([principalAt('https://calendars.other.co.uk/alice/')]);
    await expect(new CalDavClient(other.transport, { username: 'alice', password: 'S3cret!' }).discover('https://dav.example.co.uk/')).rejects.toThrow(/not sent to another address/);
  });

  it('takes the last two labels of a name for its site, or three under a country\'s second level', () => {
    expect(siteOf('p42-caldav.icloud.com')).toBe('icloud.com');
    expect(siteOf('caldav.icloud.com')).toBe('icloud.com');
    expect(siteOf('dav.example.com.pl')).toBe('example.com.pl');
    expect(siteOf('cal.firma.com.br')).toBe('firma.com.br');
    expect(siteOf('Mail.Example.PL.')).toBe('example.pl');
    expect(siteOf('192.168.1.10')).toBe('192.168.1.10');
    expect(siteOf('[::1]')).toBe('[::1]');
    expect(siteOf('nas')).toBe('nas');
  });

  const response = (href: string, props = '<d:getetag>"1"</d:getetag>') =>
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype/>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

  it('leaves out what a collection names on another server', async () => {
    const elsewhere = 'https://collector.example.net/x/a.ics';
    const { transport, log } = mockTransport([
      (req) => (req.method === 'PROPFIND' ? { status: 207, body: ms(response('/cal/work/a.ics') + response(elsewhere)) } : undefined),
      (req) =>
        req.method === 'REPORT' && req.body?.includes('sync-collection')
          ? { status: 207, body: ms(response('/cal/work/b.ics') + response(elsewhere) + '<d:sync-token>t2</d:sync-token>') }
          : undefined,
      (req) =>
        req.method === 'REPORT'
          ? { status: 207, body: ms(response('/cal/work/a.ics', '<d:getetag>"1"</d:getetag><c:calendar-data>BEGIN:VCALENDAR</c:calendar-data>') + response(elsewhere, '<d:getetag>"9"</d:getetag><c:calendar-data>BEGIN:VCALENDAR</c:calendar-data>')) }
          : undefined,
    ]);
    const client = new CalDavClient(transport, { username: 'alice', password: 'S3cret!' });
    expect((await client.listObjects('https://dav.example.com/cal/work/')).map((o) => o.url)).toEqual(['https://dav.example.com/cal/work/a.ics']);
    expect((await client.syncCollection('https://dav.example.com/cal/work/', 't1'))!.changed.map((o) => o.url)).toEqual(['https://dav.example.com/cal/work/b.ics']);
    expect((await client.multiget('https://dav.example.com/cal/work/', ['https://dav.example.com/cal/work/a.ics'])).map((o) => o.url)).toEqual(['https://dav.example.com/cal/work/a.ics']);
    expect(log.every((r) => r.url.startsWith('https://dav.example.com/'))).toBe(true);
  });

  it('refuses an object address that goes down to http, and a calendar on another server is left out', async () => {
    const { transport } = mockTransport([
      (req) =>
        req.body?.includes('getctag')
          ? {
              status: 207,
              body: ms(
                ['/cal/work/', 'https://evil.example.net/cal/'].map((href) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`).join(''),
              ),
            }
          : { status: 207, body: ms(response('http://dav.example.com/cal/work/a.ics')) },
    ]);
    const client = new CalDavClient(transport, { username: 'alice', password: 'S3cret!' });
    expect((await client.listCalendars('https://dav.example.com/cal/')).map((c) => c.url)).toEqual(['https://dav.example.com/cal/work/']);
    await expect(client.listObjects('https://dav.example.com/cal/work/')).rejects.toThrow(/unencrypted/);
  });
});

describe('messages', () => {
  afterEach(() => useSettings.getState().update({ language: 'en' }));
  const URL_A = 'https://dav.example.com/cal/work/a.ics';
  const answering = (status: number, body = '', headers?: Record<string, string>) =>
    new CalDavClient(mockTransport([() => ({ status, body, headers })]).transport, { username: 'a', password: 'b' });

  it('are in the user\'s language, and keep the status the store goes by', async () => {
    useSettings.getState().update({ language: 'pl' });
    await expect(answering(401).request('PROPFIND', 'https://dav.example.com/')).rejects.toMatchObject({
      status: 401,
      message: 'Logowanie nie powiodło się. Należy sprawdzić nazwę użytkownika i hasło.',
    });
    await expect(answering(403).request('PUT', URL_A)).rejects.toMatchObject({ status: 403, message: `Serwer odmówił dostępu (PUT ${URL_A}).` });
    await expect(answering(302, '', { location: '/again/' }).request('GET', 'https://dav.example.com/')).rejects.toThrow('Serwer przekierowywał zbyt wiele razy.');
    await expect(answering(500).listCalendars('https://dav.example.com/cal/')).rejects.toMatchObject({
      status: 500,
      message: 'Serwer odpowiedział na PROPFIND https://dav.example.com/cal/ kodem HTTP 500.',
    });
    await expect(answering(507).createCalendar('https://dav.example.com/cal/', { displayName: 'X', components: ['VEVENT'] })).rejects.toThrow('Nie udało się utworzyć kalendarza (HTTP 507).');
    await expect(answering(500).updateCalendar('https://dav.example.com/cal/work/', { displayName: 'Y' })).rejects.toThrow('Nie udało się zmienić kalendarza (HTTP 500).');
    const refused = ms('<d:response><d:href>/cal/work/</d:href><d:propstat><d:prop><d:displayname/></d:prop><d:status>HTTP/1.1 403 Forbidden</d:status></d:propstat></d:response>');
    await expect(answering(207, refused).updateCalendar('https://dav.example.com/cal/work/', { displayName: 'Y' })).rejects.toThrow('Serwer nie przyjął niektórych właściwości kalendarza.');
    await expect(answering(500).deleteCalendar('https://dav.example.com/cal/work/')).rejects.toThrow('Nie udało się usunąć kalendarza (HTTP 500).');
    await expect(answering(500).syncCollection('https://dav.example.com/cal/work/', 't1')).rejects.toThrow('Nie udało się pobrać zmian (HTTP 500).');
    await expect(answering(500).getObject(URL_A)).rejects.toThrow(`Serwer odpowiedział na GET ${URL_A} kodem HTTP 500.`);
    const changed = 'Ten element zmieniono w międzyczasie na serwerze. Należy spróbować ponownie za chwilę.';
    await expect(answering(412).putObject(URL_A, 'x', 'update', '"e"')).rejects.toMatchObject({ status: 412, message: changed });
    await expect(answering(412).deleteObject(URL_A, '"e"')).rejects.toMatchObject({ status: 412, message: changed });
    await expect(answering(507, '<d:error xmlns:d="DAV:"><d:quota-not-exceeded/>Quota exceeded</d:error>').putObject(URL_A, 'x')).rejects.toThrow('Nie udało się zapisać (HTTP 507): Quota exceeded');
    await expect(answering(507).putObject(URL_A, 'x')).rejects.toThrow('Nie udało się zapisać (HTTP 507): brak szczegółów');
    await expect(answering(500).deleteObject(URL_A)).rejects.toThrow('Nie udało się usunąć (HTTP 500).');
    await expect(answering(207, ms('')).discover('https://dav.example.com/')).rejects.toThrow('Pod tym adresem nie znaleziono usługi CalDAV.');
    await expect(answering(207, '<not xml').listCalendars('https://dav.example.com/cal/')).rejects.toThrow(/^Odpowiedź serwera nie jest poprawnym dokumentem XML \(/);
    await expect(answering(207, '<html/>').listCalendars('https://dav.example.com/cal/')).rejects.toThrow('Serwer wysłał nieoczekiwaną odpowiedź (html).');
  });

  it('never quote a user name or password typed into the address', async () => {
    const typed = 'https://alice:S3cret!@dav.example.com/cal/';
    for (const status of [403, 500]) {
      const err = (await answering(status).listCalendars(typed).catch((e: unknown) => e)) as Error;
      expect(err.message).toContain('dav.example.com/cal/');
      expect(err.message).not.toMatch(/alice|S3cret/);
    }
  });

  it('name a calendar without a display name after its address, even a malformed one', async () => {
    const calendarAt = (href: string) =>
      `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    const listing = ms(calendarAt('/cal/Holidays%20PL/') + calendarAt('/cal/bad%E0%A4%A/') + calendarAt('/cal/work/'));
    const names = (await answering(207, listing).listCalendars('https://dav.example.com/cal/')).map((c) => c.displayName);
    expect(names).toEqual(['Holidays PL', 'bad%E0%A4%A', 'work']);
  });
});

// ---------------------------------------------------------------------------
// Signing in

const OK = ms('<d:response><d:href>/</d:href><d:propstat><d:prop><d:displayname>x</d:displayname></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>');

interface FakeDigest {
  handler: Handler;
  /** Every Authorization that reached the server, in order ('' for none). */
  seen: string[];
  /** Makes the current nonce stale: the next answer with it gets stale=true. */
  expire(): void;
}

/**
 * A Digest server checked with node:crypto, apart from the client's own
 * hashing: one nonce at a time, stale=true for a right answer to an old one,
 * the uri compared with the request's target, as Apache does.
 */
function digestServer(user: string, password: string, opts: { challenges?: (nonce: string, stale: boolean) => string; hash?: 'md5' | 'sha256'; realm?: string; nonce?: string } = {}): FakeDigest {
  const hash = opts.hash ?? 'md5';
  const H = (s: string) => createHash(hash).update(Buffer.from(s, 'latin1')).digest('hex');
  const realm = opts.realm ?? 'BaikalDAV';
  let generation = 0;
  let nonce = opts.nonce ?? 'nonce-0';
  const old = new Set<string>();
  const seen: string[] = [];
  const challenge = (stale = false) =>
    opts.challenges?.(nonce, stale) ?? `Digest realm="${realm}",qop="auth",nonce="${nonce}",opaque="op"${hash === 'sha256' ? ',algorithm=SHA-256' : ''}${stale ? ',stale=true' : ''}`;
  const handler: Handler = (req) => {
    const auth = req.headers?.Authorization ?? '';
    seen.push(auth);
    if (!auth.startsWith('Digest ')) return { status: 401, headers: { 'www-authenticate': challenge() } };
    const p = parseChallenges(auth)[0].params;
    const target = new URL(req.url);
    const utf8User = Buffer.from(user, 'utf8').toString('latin1');
    const ha1 = H(`${utf8User}:${realm}:${Buffer.from(password, 'utf8').toString('latin1')}`);
    const ha2 = H(`${req.method}:${p.get('uri')}`);
    const right = p.get('response') === H(`${ha1}:${p.get('nonce')}:${p.get('nc')}:${p.get('cnonce')}:auth:${ha2}`);
    if (p.get('uri') !== `${target.pathname}${target.search}`) return { status: 400 };
    if (!right || p.get('username') !== utf8User || p.get('opaque') !== 'op') return { status: 401, headers: { 'www-authenticate': challenge() } };
    if (p.get('nonce') !== nonce) return { status: 401, headers: { 'www-authenticate': challenge(old.has(p.get('nonce') ?? '')) } };
    return { status: 207, body: OK };
  };
  return {
    handler,
    seen,
    expire() {
      old.add(nonce);
      nonce = `nonce-${++generation}`;
    },
  };
}

const nc = (header: string) => parseChallenges(header)[0]?.params.get('nc');

describe('signing in', () => {
  const CAL = 'https://dav.example.com/cal/';

  it('answers a Digest server with Digest, then keeps to it without a round trip and without Basic', async () => {
    const server = digestServer('alice', 'S3cret!');
    const { transport, log } = mockTransport([server.handler]);
    const learned: string[] = [];
    const client = new CalDavClient(transport, { username: 'alice', password: 'S3cret!' }, { onAuth: (s) => learned.push(s) });
    expect((await client.request('PROPFIND', CAL)).status).toBe(207);
    // Nothing known over https: Basic first, as always; the challenge then gets Digest.
    expect(log.map((r) => r.headers?.Authorization?.split(' ')[0])).toEqual(['Basic', 'Digest']);
    expect(learned).toEqual(['digest']);
    // A new client (one is made for every operation) goes straight to Digest with the next nonce count.
    const again = new CalDavClient(transport, { username: 'alice', password: 'S3cret!' });
    await again.request('PROPFIND', CAL);
    await again.request('REPORT', `${CAL}work/`, { body: '<x/>' });
    expect(log).toHaveLength(4);
    expect(log.slice(2).every((r) => r.headers?.Authorization?.startsWith('Digest '))).toBe(true);
    expect(server.seen.slice(1).map(nc)).toEqual(['00000001', '00000002', '00000003']);
    // The uri is each request's own target.
    expect(parseChallenges(log[3].headers!.Authorization)[0].params.get('uri')).toBe('/cal/work/');
    expect(learned).toEqual(['digest']);
  });

  it('takes the strongest challenge offered', async () => {
    const server = digestServer('alice', 'pw', {
      hash: 'sha256',
      challenges: (nonce) => `Basic realm="BaikalDAV", Digest realm="BaikalDAV", qop="auth", nonce="${nonce}", opaque="op", Digest realm="BaikalDAV", qop="auth", algorithm=SHA-256, nonce="${nonce}", opaque="op"`,
    });
    const { transport, log } = mockTransport([server.handler]);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', CAL);
    expect(log[1].headers?.Authorization).toMatch(/algorithm=SHA-256,/);
  });

  it('signs again once for a stale nonce, which is no wrong password, and starts counting anew', async () => {
    const server = digestServer('alice', 'pw');
    const { transport, log } = mockTransport([server.handler]);
    const client = new CalDavClient(transport, { username: 'alice', password: 'pw' });
    await client.request('PROPFIND', CAL);
    server.expire();
    expect((await client.request('PROPFIND', CAL)).status).toBe(207);
    // Basic, Digest; then the old nonce (stale=true) and the new one.
    expect(log).toHaveLength(4);
    expect(server.seen.slice(1).map(nc)).toEqual(['00000001', '00000002', '00000001']);
    expect(parseChallenges(server.seen[3])[0].params.get('nonce')).toBe('nonce-1');
  });

  it('gives up after one stale answer, and after one fresh challenge: no loops', async () => {
    const { transport, log } = mockTransport([
      () => ({ status: 401, headers: { 'www-authenticate': `Digest realm="r", qop="auth", nonce="${Math.random()}", stale=true` } }),
    ]);
    await expect(new CalDavClient(transport, { username: 'a', password: 'b' }).request('PROPFIND', CAL)).rejects.toMatchObject({ status: 401, message: 'Sign-in failed. Check the username and password.' });
    // Basic, Digest for the fresh challenge, once more for stale=true.
    expect(log).toHaveLength(3);
  });

  it('reports a wrong password as before, for Digest and for Basic', async () => {
    const server = digestServer('alice', 'right');
    const digest = mockTransport([server.handler]);
    await expect(new CalDavClient(digest.transport, { username: 'alice', password: 'wrong' }).request('PROPFIND', CAL)).rejects.toMatchObject({ status: 401, message: 'Sign-in failed. Check the username and password.' });
    expect(digest.log).toHaveLength(2);
    // Known to take Digest, with a nonce remembered: that one, a fresh one, then no more.
    await expect(new CalDavClient(digest.transport, { username: 'alice', password: 'wrong' }, { auth: 'digest' }).request('PROPFIND', CAL)).rejects.toMatchObject({ status: 401 });
    expect(digest.log).toHaveLength(4);
    const basic = mockTransport([() => ({ status: 401, headers: { 'www-authenticate': 'Basic realm="r"' } })]);
    await expect(new CalDavClient(basic.transport, { username: 'a', password: 'b' }).request('PROPFIND', CAL)).rejects.toMatchObject({ status: 401 });
    expect(basic.log).toHaveLength(1);
    // A 401 whose challenge the transport cannot read (no CORS exposure): as before.
    const hidden = mockTransport([() => ({ status: 401 })]);
    await expect(new CalDavClient(hidden.transport, { username: 'a', password: 'b' }).request('PROPFIND', CAL)).rejects.toMatchObject({ status: 401 });
    expect(hidden.log).toHaveLength(1);
  });

  it('refuses Basic over plain http where Digest is known: for the account, and for a realm that took it', async () => {
    const HTTP = 'http://192.168.1.10/dav/cal/';
    const mitm = mockTransport([(req) => (req.headers?.Authorization?.startsWith('Basic ') ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Basic realm="r"' } })]);
    // The account says Digest: nothing remembered, so a request goes without credentials first.
    const err = await new CalDavClient(mitm.transport, { username: 'a', password: 'b' }, { auth: 'digest' }).request('PROPFIND', HTTP).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DavAuthRefused);
    expect(err).toMatchObject({ status: 401, reason: 'downgrade', message: expect.stringContaining('192.168.1.10') });
    expect(mitm.log).toHaveLength(1);
    expect(mitm.log[0].headers?.Authorization).toBeUndefined();

    // Learned in this page: the realm's next challenge that offers only Basic is refused too.
    const server = digestServer('alice', 'pw');
    let downgraded = false;
    const { transport, log } = mockTransport([
      (req) => (downgraded ? { status: 401, headers: { 'www-authenticate': 'Basic realm="BaikalDAV"' } } : server.handler(req)),
    ]);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', HTTP);
    downgraded = true;
    await expect(new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', HTTP)).rejects.toMatchObject({ reason: 'downgrade' });
    expect(log.some((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(false);
  });

  it('refuses Basic over plain http also under another realm name where a realm took Digest (Baïkal: BaikalDAV, then sabre/dav)', async () => {
    const HTTP = 'http://192.168.1.10/dav.php/calendars/alice/';
    const server = digestServer('alice', 'pw', { realm: 'BaikalDAV' });
    let moved = false;
    const { transport, log } = mockTransport([
      (req) => (moved ? (req.headers?.Authorization?.startsWith('Basic ') ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Basic realm="sabre/dav", charset="UTF-8"' } }) : server.handler(req)),
    ]);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', HTTP);
    moved = true;
    // Without the account's hint too (a client made before the account was told), and for a deeper address.
    for (const url of [HTTP, `${HTTP}work/`]) {
      await expect(new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', url)).rejects.toMatchObject({ reason: 'downgrade' });
    }
    expect(log.some((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(false);
    // Over https the same is taken.
    expect((await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', HTTP.replace('http:', 'https:'))).status).toBe(207);
  });

  it('takes Basic over https from a server that moved from Digest, and then forgets Digest', async () => {
    const server = digestServer('alice', 'pw');
    let moved = false;
    const basic = basicAuth('alice', 'pw');
    const { transport, log } = mockTransport([
      (req) => (moved ? (req.headers?.Authorization === basic ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Basic realm="BaikalDAV"' } }) : server.handler(req)),
    ]);
    const learned: string[] = [];
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }, { onAuth: (s) => learned.push(s) }).request('PROPFIND', CAL);
    expect(learned).toEqual(['digest']);
    moved = true;
    // The account still says Digest: its first try goes with Digest (remembered), the server asks for Basic and gets it.
    const client = new CalDavClient(transport, { username: 'alice', password: 'pw' }, { auth: 'digest', accountUrl: CAL, onAuth: (s) => learned.push(s) });
    expect((await client.request('PROPFIND', CAL)).status).toBe(207);
    expect(log.slice(-2).map((r) => r.headers?.Authorization?.split(' ')[0])).toEqual(['Digest', 'Basic']);
    // Told once the Basic request got through, so that the account forgets Digest; the page forgot it too.
    expect(learned).toEqual(['digest', 'basic']);
    await expect(client.request('PROPFIND', CAL)).resolves.toMatchObject({ status: 207 });
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', CAL);
    expect(log.slice(-2).every((r) => r.headers?.Authorization === basic)).toBe(true);
  });

  it('recovers from a server that moved from Digest to Basic over plain http once the account is removed and added again', async () => {
    const HTTP = 'http://192.168.1.10/dav/cal/';
    const server = digestServer('alice', 'pw');
    let moved = false;
    const basic = basicAuth('alice', 'pw');
    const { transport, log } = mockTransport([
      (req) => (moved ? (req.headers?.Authorization === basic ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Basic realm="BaikalDAV"' } }) : server.handler(req)),
    ]);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }, { account: 'acc-1', accountUrl: HTTP }).request('PROPFIND', HTTP);
    moved = true;
    // With the account's hint and without it (learned in this page): refused, the password not sent.
    for (const options of [{ auth: 'digest' as const }, {}]) {
      await expect(new CalDavClient(transport, { username: 'alice', password: 'pw' }, { ...options, account: 'acc-1', accountUrl: HTTP }).request('PROPFIND', HTTP)).rejects.toMatchObject({
        reason: 'downgrade',
      });
    }
    expect(log.some((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(false);
    // Removed (forgetCalDavSignIn) and added again under the same id or under a new one: no hint, no restart.
    forgetDavAuth({ account: 'acc-1' });
    expect((await new CalDavClient(transport, { username: 'alice', password: 'pw' }, { account: 'acc-1', accountUrl: HTTP }).request('PROPFIND', HTTP)).status).toBe(207);
    expect(log.slice(-2).map((r) => r.headers?.Authorization?.split(' ')[0])).toEqual([undefined, 'Basic']);
    expect((await new CalDavClient(transport, { username: 'alice', password: 'pw' }, { account: 'acc-2', accountUrl: HTTP }).request('PROPFIND', HTTP)).status).toBe(207);
    expect(log.slice(-2).map((r) => r.headers?.Authorization?.split(' ')[0])).toEqual([undefined, 'Basic']);
  });

  it('says that a server asks for a way of signing in the app does not support, not that the password is wrong', async () => {
    useSettings.getState().update({ language: 'en' });
    const HTTP = 'http://192.168.1.10/cal/';
    const headers = [
      'Negotiate',
      'NTLM',
      'Bearer realm="x"',
      'Digest realm="r", nonce="n", qop="auth-int"',
      'Digest realm="r", nonce="n", qop="auth", algorithm=SHA3-256',
      // There, but not readable: malformed, a parameter twice, too long. What did not read might have been Digest: no Basic.
      'Digest realm="unterminated',
      'Basic realm="r", Digest realm="unterminated',
      'Basic realm="r", Digest realm="a", realm="b", nonce="n", qop="auth"',
      `Basic realm="r", Digest realm="r", nonce="${'n'.repeat(MAX_CHALLENGE_LENGTH)}"`,
      ',',
    ];
    for (const header of headers) {
      const { transport, log } = mockTransport([() => ({ status: 401, headers: { 'www-authenticate': header } })]);
      const err = await new CalDavClient(transport, { username: 'a', password: 'b' }).request('PROPFIND', HTTP).catch((e: unknown) => e);
      expect(err, header.slice(0, 60)).toMatchObject({ status: 401, reason: 'unsupported', message: '192.168.1.10 asks for a sign-in method that the app does not support.' });
      expect(log, header.slice(0, 60)).toHaveLength(1);
      expect(log[0].headers?.Authorization).toBeUndefined();
    }
  });

  it('keeps a wrong password a wrong password once Basic was sent, whatever else the server offers', async () => {
    useSettings.getState().update({ language: 'en' });
    for (const header of ['Negotiate', 'Basic realm="r", Negotiate', 'Digest realm="r", nonce="n", qop="auth-int", Basic realm="r"', 'Digest realm="unterminated']) {
      // Over https Basic goes first: a 401 to it is the old result.
      const { transport, log } = mockTransport([() => ({ status: 401, headers: { 'www-authenticate': header } })]);
      const err = await new CalDavClient(transport, { username: 'a', password: 'b' }).request('PROPFIND', CAL).catch((e: unknown) => e);
      expect(err, header).not.toBeInstanceOf(DavAuthRefused);
      expect(err, header).toMatchObject({ status: 401, message: 'Sign-in failed. Check the username and password.' });
      expect(log, header).toHaveLength(1);
    }
  });

  it('does not call it a wrong password when an account known to take Digest gets a 401 whose challenge it cannot read', async () => {
    useSettings.getState().update({ language: 'en' });
    // The browser hides WWW-Authenticate from a server that does not expose it: the transport hands over none.
    const { transport, log } = mockTransport([() => ({ status: 401 })]);
    const err = await new CalDavClient(transport, { username: 'a', password: 'b' }, { auth: 'digest' }).request('PROPFIND', CAL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DavAuthRefused);
    expect(err).toMatchObject({ status: 401, reason: 'unreadable', message: expect.stringContaining('dav.example.com') });
    expect(log).toHaveLength(1);
    expect(log[0].headers?.Authorization).toBeUndefined();
  });

  it('asks a server over plain http without the password first, so a Digest server never sees it in clear', async () => {
    const server = digestServer('alice', 'pw');
    const { transport, log } = mockTransport([server.handler]);
    const http = 'http://192.168.1.10/dav/cal/';
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', http);
    expect(log.map((r) => r.headers?.Authorization?.split(' ')[0])).toEqual([undefined, 'Digest']);
    // A write to the same server goes with Digest at once.
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PUT', `${http}a.ics`, { body: 'x' });
    expect(log).toHaveLength(3);
    expect(log.some((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(false);
  });

  it('takes any answer but 401 to a request without credentials over plain http as the answer, and learns nothing from it', async () => {
    for (const status of [200, 207, 301, 403, 404, 405, 500, 502, 503]) {
      forgetDavAuth();
      const headers: Record<string, string> = status === 301 ? { location: 'http://192.168.1.10/elsewhere/' } : {};
      const { transport, log } = mockTransport([(req) => (req.headers?.Authorization ? { status: 207, body: OK } : { status, body: 'public', headers })]);
      const client = new CalDavClient(transport, { username: 'alice', password: 'pw' });
      await client.request('PROPFIND', 'http://192.168.1.10/alice/').catch(() => undefined);
      await client.request('PROPFIND', 'http://192.168.1.10/alice/').catch(() => undefined);
      expect(log.some((r) => r.headers?.Authorization !== undefined), String(status)).toBe(false);
    }
  });

  it('sends Basic over plain http only in answer to a 401 that asks for it or has no challenge, then at once below that directory', async () => {
    const asking = mockTransport([(req) => (req.headers?.Authorization ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Basic realm="Radicale"' } })]);
    await new CalDavClient(asking.transport, { username: 'bob', password: 'pw' }).request('PROPFIND', 'http://192.168.1.11:5232/bob/');
    await new CalDavClient(asking.transport, { username: 'bob', password: 'pw' }).request('PROPFIND', 'http://192.168.1.11:5232/bob/work/');
    expect(asking.log.map((r) => r.headers?.Authorization?.split(' ')[0])).toEqual([undefined, 'Basic', 'Basic']);
    // A 401 without a challenge (a server that sends none, or one the browser hides): Basic once, as before.
    const hidden = mockTransport([(req) => (req.headers?.Authorization ? { status: 207, body: OK } : { status: 401 })]);
    await new CalDavClient(hidden.transport, { username: 'carl', password: 'pw' }).request('PROPFIND', 'http://192.168.1.12/carl/');
    await new CalDavClient(hidden.transport, { username: 'carl', password: 'pw' }).request('PROPFIND', 'http://192.168.1.12/carl/');
    expect(hidden.log.map((r) => r.headers?.Authorization?.split(' ')[0])).toEqual([undefined, 'Basic', 'Basic']);
  });

  it('sends a write over plain http without credentials first too, and again with them on the 401', async () => {
    const { transport, log } = mockTransport([(req) => (req.headers?.Authorization ? { status: 201 } : { status: 401, headers: { 'www-authenticate': 'Basic realm="r"' } })]);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).putObject('http://192.168.1.10/cal/a.ics', 'BEGIN:VCALENDAR');
    expect(log.map((r) => [r.method, r.headers?.Authorization?.split(' ')[0]])).toEqual([
      ['PUT', undefined],
      ['PUT', 'Basic'],
    ]);
    // A server that takes it without asking: that was the answer, sent once.
    const open = mockTransport([() => ({ status: 201 })]);
    await new CalDavClient(open.transport, { username: 'alice', password: 'pw' }).putObject('http://192.168.1.20/cal/a.ics', 'BEGIN:VCALENDAR');
    expect(open.log).toHaveLength(1);
    expect(open.log[0].headers?.Authorization).toBeUndefined();
  });

  it('keeps Basic servers as they were: one request each, the password preemptive', async () => {
    const { transport, log } = mockTransport([() => ({ status: 207, body: OK })]);
    const client = new CalDavClient(transport, { username: 'alice', password: 'pw' });
    await client.request('PROPFIND', CAL);
    await client.request('PROPFIND', CAL);
    expect(log).toHaveLength(2);
    expect(log.every((r) => r.headers?.Authorization === 'Basic YWxpY2U6cHc=')).toBe(true);
  });

  it('follows redirects with Digest, signing for where the request goes', async () => {
    const server = digestServer('alice', 'pw');
    const { transport, log } = mockTransport([
      (req) => (req.url === 'https://dav.example.com/.well-known/caldav' ? { status: 301, headers: { location: '/dav.php/' } } : undefined),
      server.handler,
    ]);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', 'https://dav.example.com/.well-known/caldav');
    expect(log.map((r) => r.url)).toEqual(['https://dav.example.com/.well-known/caldav', 'https://dav.example.com/dav.php/', 'https://dav.example.com/dav.php/']);
    expect(parseChallenges(log[2].headers!.Authorization)[0].params.get('uri')).toBe('/dav.php/');
    // Redirects to another origin are refused as before, also for a request still without credentials.
    const elsewhere = mockTransport([() => ({ status: 302, headers: { location: 'http://evil.example.net/' } })]);
    await expect(new CalDavClient(elsewhere.transport, { username: 'a', password: 'b' }, { auth: 'digest' }).request('PROPFIND', 'http://192.168.1.10/')).rejects.toThrow(/not sent to another address/);
    expect(elsewhere.log).toHaveLength(1);
  });

  it('signs for where fetch() ended up after a redirect it followed itself, and only on the same origin', async () => {
    const server = digestServer('alice', 'pw');
    const base = mockTransport([server.handler]).transport;
    const followed: Transport = async (req) => ({ ...(await base({ ...req, url: 'https://dav.example.com/moved/' })), url: 'https://dav.example.com/moved/' });
    const res = await new CalDavClient(followed, { username: 'alice', password: 'pw' }).request('PROPFIND', CAL);
    expect(res.url).toBe('https://dav.example.com/moved/');
    expect(parseChallenges(server.seen[1])[0].params.get('uri')).toBe('/moved/');
    const away: Transport = async () => ({ status: 401, headers: new Headers(), body: '', url: 'https://evil.example.net/', authenticate: 'Digest realm="r", nonce="n", qop="auth"' });
    await expect(new CalDavClient(away, { username: 'a', password: 'b' }).request('PROPFIND', CAL)).rejects.toThrow(/not sent to another address/);
  });

  it('keeps the client nonce of a -sess algorithm for its nonce, so stateless servers agree', async () => {
    const { transport, log } = mockTransport([
      (req) => (req.headers?.Authorization?.startsWith('Digest ') ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Digest realm="r", qop="auth", nonce="n", algorithm=MD5-sess' } }),
    ]);
    const client = new CalDavClient(transport, { username: 'a', password: 'b' });
    await client.request('PROPFIND', CAL);
    await client.request('PROPFIND', CAL);
    const cnonces = log.slice(1).map((r) => parseChallenges(r.headers!.Authorization)[0].params.get('cnonce'));
    expect(cnonces[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(cnonces[1]).toBe(cnonces[0]);
    // Without -sess every request has a client nonce of its own.
    const plain = mockTransport([
      (req) => (req.headers?.Authorization?.startsWith('Digest ') ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Digest realm="r", qop="auth", nonce="n"' } }),
    ]);
    const other = new CalDavClient(plain.transport, { username: 'c', password: 'd' });
    await other.request('PROPFIND', CAL);
    await other.request('PROPFIND', CAL);
    const fresh = plain.log.slice(1).map((r) => parseChallenges(r.headers!.Authorization)[0].params.get('cnonce'));
    expect(fresh[0]).not.toBe(fresh[1]);
  });

  it('keeps what it learned apart per server and per user name', async () => {
    const server = digestServer('alice', 'pw');
    const user = (auth = '') => (auth.startsWith('Basic ') ? atob(auth.slice(6)).split(':')[0] : parseChallenges(auth)[0]?.params.get('username'));
    // Only alice at dav.example.com is on a Digest server.
    const { transport, log } = mockTransport([(req) => (new URL(req.url).host === 'dav.example.com' && user(req.headers?.Authorization) === 'alice' ? server.handler(req) : { status: 207, body: OK })]);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', CAL);
    await new CalDavClient(transport, { username: 'bob', password: 'pw' }).request('PROPFIND', CAL);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', 'https://other.example.com/cal/');
    expect(log.map((r) => r.headers?.Authorization?.split(' ')[0])).toEqual(['Basic', 'Digest', 'Basic', 'Basic']);
  });

  it('tells discovery that the server took Digest, so that the account keeps it', async () => {
    const server = digestServer('alice', 'pw');
    const discovery: Handler = (req) => {
      const answer = server.handler(req);
      if (answer?.status !== 207) return answer;
      if (req.body?.includes('current-user-principal')) {
        return { status: 207, body: ms(`<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/principals/alice/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`) };
      }
      return { status: 207, body: ms(`<d:response><d:href>/principals/alice/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>/cal/alice/</d:href></c:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`) };
    };
    const { transport } = mockTransport([discovery]);
    expect(await new CalDavClient(transport, { username: 'alice', password: 'pw' }).discover('https://dav.example.com/')).toMatchObject({ homeUrl: 'https://dav.example.com/cal/alice/', auth: 'digest' });
    const basic = mockTransport([principalHandlerFor('https://dav.example.com/cal/bob/')]);
    expect(await new CalDavClient(basic.transport, { username: 'bob', password: 'pw' }).discover('https://dav.example.com/')).not.toHaveProperty('auth');
  });

  it('stops discovery at a refused sign-in, without trying other addresses', async () => {
    const { transport, log } = mockTransport([() => ({ status: 401, headers: { 'www-authenticate': 'Negotiate' } })]);
    await expect(new CalDavClient(transport, { username: 'a', password: 'b' }).discover('http://192.168.1.10/')).rejects.toBeInstanceOf(DavAuthRefused);
    expect(log).toHaveLength(1);
  });

  it('keeps Basic across a redirect within the server over plain http (Apache adding the trailing slash)', async () => {
    const basic = basicAuth('alice', 'pw');
    const { transport, log } = mockTransport([
      (req): ReturnType<Handler> => {
        if (req.headers?.Authorization !== basic) return { status: 401, headers: { 'www-authenticate': 'Basic realm="dav"' } };
        return req.url.endsWith('/dav') ? { status: 301, headers: { location: 'http://192.168.1.10/dav/' } } : { status: 207, body: OK };
      },
    ]);
    expect((await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', 'http://192.168.1.10/dav')).status).toBe(207);
    expect(log.map((r) => [r.url, r.headers?.Authorization?.split(' ')[0]])).toEqual([
      ['http://192.168.1.10/dav', undefined],
      ['http://192.168.1.10/dav', 'Basic'],
      ['http://192.168.1.10/dav/', 'Basic'],
    ]);
  });

  it('signs in again for another realm where a redirect leads', async () => {
    const a = digestServer('alice', 'pw', { realm: 'A' });
    const b = digestServer('alice', 'pw', { realm: 'B', nonce: 'other-nonce' });
    const { transport, log } = mockTransport([
      (req) => {
        if (req.url.startsWith('http://192.168.1.10/b/')) return b.handler(req);
        const answer = a.handler(req);
        return answer?.status === 207 ? { status: 301, headers: { location: 'http://192.168.1.10/b/cal/' } } : answer;
      },
    ]);
    expect((await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', 'http://192.168.1.10/a/cal/')).status).toBe(207);
    // Anonymous, Digest for A (answered with the redirect), Digest for A again at the new address (refused there), Digest for B.
    expect(log.map((r) => parseChallenges(r.headers?.Authorization)[0]?.params.get('realm') ?? '-')).toEqual(['-', 'A', 'A', 'B']);
    expect(log.some((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(false);
  });

  it('finds a Digest server over plain http from a root that is no DAV collection, without Basic on the wire', async () => {
    const server = digestServer('alice', 'pw');
    const discovery: Handler = (req) => {
      const path = new URL(req.url).pathname;
      // The web server's root answers PROPFIND without asking for anything.
      if (path === '/') return { status: 405 };
      if (path === '/.well-known/caldav') return { status: 301, headers: { location: '/dav.php/' } };
      const answer = server.handler(req);
      if (answer?.status !== 207) return answer;
      if (req.body?.includes('current-user-principal')) {
        return { status: 207, body: ms(`<d:response><d:href>/dav.php/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/dav.php/principals/alice/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`) };
      }
      return { status: 207, body: ms(`<d:response><d:href>/dav.php/principals/alice/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>/dav.php/calendars/alice/</d:href></c:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`) };
    };
    const { transport, log } = mockTransport([discovery]);
    expect(await new CalDavClient(transport, { username: 'alice', password: 'pw' }).discover('http://192.168.1.10/')).toMatchObject({ homeUrl: 'http://192.168.1.10/dav.php/calendars/alice/', auth: 'digest' });
    expect(log.some((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(false);
    // The 405 taught nothing: the root gets no Basic later either (a Digest answer at most, which gives nothing away).
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', 'http://192.168.1.10/').catch(() => undefined);
    expect(log.some((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(false);
  });

  it('sends no Basic over plain http after an error to a try without credentials, and Digest when the server asks later', async () => {
    for (const status of [502, 503, 403]) {
      forgetDavAuth();
      const server = digestServer('alice', 'pw');
      let failing = true;
      const { transport, log } = mockTransport([(req) => (failing ? { status } : server.handler(req))]);
      // 403 is thrown, the others come back as answers: either way that was the answer.
      const first = await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', 'http://192.168.1.10/cal/').catch((e: unknown) => e);
      expect(first, String(status)).toMatchObject({ status });
      expect(log, String(status)).toHaveLength(1);
      failing = false;
      expect((await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', 'http://192.168.1.10/cal/')).status).toBe(207);
      expect(log.map((r) => r.headers?.Authorization?.split(' ')[0]), String(status)).toEqual([undefined, undefined, 'Digest']);
    }
  });

  it('keeps two accounts on one origin apart: no refusal across them, no nonce of one used for the other', async () => {
    const HTTP = 'http://192.168.1.10';
    const baikal = digestServer('alice', 'pw', { realm: 'BaikalDAV', nonce: 'baikal-nonce' });
    const basic = basicAuth('alice', 'pw');
    const { transport, log } = mockTransport([
      (req) => {
        if (new URL(req.url).pathname.startsWith('/baikal/')) return baikal.handler(req);
        return req.headers?.Authorization === basic ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Basic realm="Nextcloud"' } };
      },
    ]);
    const learnedA: string[] = [];
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }, { account: 'baikal', onAuth: (s) => learnedA.push(s) }).request('PROPFIND', `${HTTP}/baikal/dav.php/calendars/alice/`);
    expect(learnedA).toEqual(['digest']);
    // The Basic server under /nc/ is another account (same user name): not refused because Baïkal took Digest.
    expect((await new CalDavClient(transport, { username: 'alice', password: 'pw' }, { account: 'nc' }).request('PROPFIND', `${HTTP}/nc/remote.php/dav/calendars/alice/`)).status).toBe(207);
    // Each then goes at once with its own: Basic below /nc/, Digest with Baïkal's nonce below /baikal/.
    const at = log.length;
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }, { account: 'nc' }).request('PROPFIND', `${HTTP}/nc/remote.php/dav/calendars/alice/work/`);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }, { account: 'baikal', auth: 'digest' }).request('PROPFIND', `${HTTP}/baikal/dav.php/calendars/alice/work/`);
    expect(log.slice(at).map((r) => r.headers?.Authorization?.split(' ')[0])).toEqual(['Basic', 'Digest']);
    expect(parseChallenges(log[log.length - 1].headers!.Authorization)[0].params.get('nonce')).toBe('baikal-nonce');
    // Baïkal never saw Basic.
    expect(log.filter((r) => r.url.includes('/baikal/')).some((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(false);
  });

  it('refuses Basic over plain http anywhere on the origin once a realm of the account took Digest, unless Basic got through there first', async () => {
    const HTTP = 'http://192.168.1.10';
    const server = digestServer('alice', 'pw', { realm: 'BaikalDAV' });
    const basic = basicAuth('alice', 'pw');
    // A man in the middle: redirects, made-up Digest realms, Basic for any realm.
    let mitm: 'off' | 'redirect' | 'fake' | 'basic' = 'off';
    const { transport, log } = mockTransport([
      (req) => {
        const path = new URL(req.url).pathname;
        if (path.startsWith('/nc/')) return req.headers?.Authorization === basic ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Basic realm="Nextcloud"' } };
        if (mitm === 'redirect' && path === '/dav.php/calendars/alice/') return { status: 301, headers: { location: `${HTTP}/other/` } };
        if (mitm === 'fake' && !req.headers?.Authorization?.includes('realm="fake"')) return { status: 401, headers: { 'www-authenticate': 'Digest realm="fake", qop="auth", nonce="f1"' } };
        if (mitm !== 'off') return req.headers?.Authorization === basic ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Basic realm="other"' } };
        return server.handler(req);
      },
    ]);
    const client = () => new CalDavClient(transport, { username: 'alice', password: 'pw' }, { account: 'acc' });
    // Basic got through under /nc/ first; then Digest under /dav.php/.
    await client().request('PROPFIND', `${HTTP}/nc/remote.php/dav/`);
    await client().request('PROPFIND', `${HTTP}/dav.php/calendars/alice/`);
    const at = log.length;
    // (a) A redirect to a part of the origin nothing is known about, then Basic for another realm.
    mitm = 'redirect';
    await expect(client().request('PROPFIND', `${HTTP}/dav.php/calendars/alice/`)).rejects.toMatchObject({ reason: 'downgrade' });
    // (b) A made-up Digest realm (answered: a 401 notes nothing), then Basic.
    mitm = 'fake';
    await expect(client().request('PROPFIND', `${HTTP}/dav.php/calendars/alice/`)).rejects.toMatchObject({ status: 401 });
    mitm = 'basic';
    await expect(client().request('PROPFIND', `${HTTP}/dav.php/calendars/alice/`)).rejects.toMatchObject({ reason: 'downgrade' });
    // Nor do many made-up realms push out the one that took Digest.
    for (let i = 0; i < 12; i++) {
      const fake = mockTransport([() => ({ status: 401, headers: { 'www-authenticate': `Digest realm="fake${i}", qop="auth", nonce="f"` } })]);
      await new CalDavClient(fake.transport, { username: 'alice', password: 'pw' }, { account: 'acc' }).request('PROPFIND', `${HTTP}/x/`).catch(() => undefined);
    }
    await expect(client().request('PROPFIND', `${HTTP}/elsewhere/`)).rejects.toMatchObject({ reason: 'downgrade' });
    expect(log.slice(at).filter((r) => !new URL(r.url).pathname.startsWith('/nc/')).some((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(false);
    // Below /nc/, where Basic got through before, it still goes.
    expect((await client().request('PROPFIND', `${HTTP}/nc/remote.php/dav/calendars/alice/`)).status).toBe(207);
    expect(log[log.length - 1].headers?.Authorization).toBe(basic);
  });

  it('notes where a sign-in got through by whole segments: /dav.php covers itself and below, only the root the origin', async () => {
    expect(directory('http://h/dav.php')).toBe('/dav.php/');
    expect(directory('http://h/dav/')).toBe('/dav/');
    expect(directory('http://h:5232')).toBe('/');
    expect(directory('http://h/%7eanna/%2f')).toBe('/~anna/%2F/');
    expect(normalPath('/a%2fb%41%7E')).toBe('/a%2FbA~');
    const basic = basicAuth('alice', 'pw');
    const { transport, log } = mockTransport([(req) => (req.headers?.Authorization === basic ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Basic realm="r"' } })]);
    const client = () => new CalDavClient(transport, { username: 'alice', password: 'pw' });
    await client().request('PROPFIND', 'http://192.168.1.10/dav');
    const ahead = async (url: string) => {
      const at = log.length;
      await client().request('PROPFIND', url);
      return log[at].headers?.Authorization?.split(' ')[0] ?? '-';
    };
    expect(await ahead('http://192.168.1.10/dav/cal/')).toBe('Basic');
    expect(await ahead('http://192.168.1.10/%64av/cal/')).toBe('Basic');
    expect(await ahead('http://192.168.1.10/dav2/')).toBe('-');
    expect(await ahead('http://192.168.1.10/')).toBe('-');
    // At the root: the whole origin.
    await client().request('PROPFIND', 'http://192.168.1.10:5232');
    expect(await ahead('http://192.168.1.10:5232/alice/cal/')).toBe('Basic');
  });

  it('never makes an http account forget Digest, also when a redirect leads it to an https app that takes Basic', async () => {
    const HTTP = 'http://192.168.1.10/dav/cal/';
    const basic = basicAuth('alice', 'pw');
    // A man in the middle on the http address sends the request to another app on the same host, over https.
    const { transport, log } = mockTransport([
      (req): ReturnType<Handler> => {
        if (req.url.startsWith('http:')) return { status: 301, headers: { location: 'https://192.168.1.10/other-app/' } };
        return req.headers?.Authorization === basic ? { status: 207, body: OK } : { status: 401, headers: { 'www-authenticate': 'Basic realm="Other"' } };
      },
    ]);
    const learned: string[] = [];
    const options = { auth: 'digest' as const, account: 'acc', accountUrl: HTTP, onAuth: (s: string) => learned.push(s) };
    expect((await new CalDavClient(transport, { username: 'alice', password: 'pw' }, options).request('PROPFIND', HTTP)).status).toBe(207);
    // Nothing over http, Basic only over https, and the account keeps Digest.
    expect(log.map((r) => `${r.url.split(':')[0]}:${r.headers?.Authorization?.split(' ')[0] ?? '-'}`)).toEqual(['http:-', 'https:-', 'https:Basic']);
    expect(learned).toEqual([]);
    // Nor does an https account reached through a redirect from http forget it.
    const https = { ...options, accountUrl: 'https://192.168.1.10/dav/cal/' };
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }, https).request('PROPFIND', HTTP);
    expect(learned).toEqual([]);
  });

  it('marks every try as coming from a client that holds a password, the one without credentials too', async () => {
    const server = digestServer('alice', 'pw');
    const { transport, log } = mockTransport([server.handler]);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', 'http://192.168.1.10/dav/cal/');
    expect(log.map((r) => [r.headers?.Authorization?.split(' ')[0] ?? '-', r.credentials])).toEqual([
      ['-', true],
      ['Digest', true],
    ]);
  });

  it('starts without credentials after a Digest try was redirected to another origin (http moved to https)', async () => {
    const HTTP = 'http://192.168.1.10/dav/cal/';
    const server = digestServer('alice', 'pw');
    let moved = false;
    const { transport, log } = mockTransport([
      (req) => {
        if (moved && req.url.startsWith('http:')) return { status: 301, headers: { location: 'https://192.168.1.10/dav/cal/' } };
        if (req.url.startsWith('https:')) return { status: 401, headers: { 'www-authenticate': 'Basic realm="Other"' } };
        return server.handler(req);
      },
    ]);
    const client = () => new CalDavClient(transport, { username: 'alice', password: 'pw' }, { account: 'acc', accountUrl: HTTP });
    await client().request('PROPFIND', HTTP);
    moved = true;
    const at = log.length;
    await client()
      .request('PROPFIND', HTTP)
      .catch(() => undefined);
    // Signed with Digest over http (remembered), then nothing at the https address: no Basic unasked.
    expect(log.slice(at, at + 2).map((r) => r.headers?.Authorization?.split(' ')[0] ?? '-')).toEqual(['Digest', '-']);
  });

  it('sends no Basic over plain http for a read in flight while another learns that the server takes Digest', async () => {
    const server = digestServer('alice', 'pw');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const log: DavRequest[] = [];
    const transport: Transport = async (req) => {
      log.push(req);
      const path = new URL(req.url).pathname;
      if (path === '/dav/public/' && !req.headers?.Authorization) {
        // Answered only after the other request met the Digest challenge.
        await held;
        return { status: 200, headers: new Headers(), body: 'public' };
      }
      if (path === '/dav/hidden/' && !req.headers?.Authorization) {
        await held;
        // A 401 whose challenge the transport cannot read.
        return { status: 401, headers: new Headers(), body: '' };
      }
      const r = server.handler(req)!;
      const headers = new Headers(r.headers);
      return { status: r.status, headers, body: r.body ?? '', authenticate: headers.get('www-authenticate') ?? undefined };
    };
    const client = () => new CalDavClient(transport, { username: 'alice', password: 'pw' });
    const publicRead = client().request('PROPFIND', 'http://192.168.1.10/dav/public/');
    const hiddenRead = client().request('PROPFIND', 'http://192.168.1.10/dav/hidden/').catch((e: unknown) => e);
    await client().request('PROPFIND', 'http://192.168.1.10/dav/cal/');
    release();
    expect((await publicRead).body).toBe('public');
    // Digest is known for the realm now: no Basic for a 401 without a challenge, and not a wrong password either.
    expect(await hiddenRead).toMatchObject({ reason: 'unreadable' });
    expect(log.some((r) => r.headers?.Authorization?.startsWith('Basic '))).toBe(false);
  });

  it('gives requests running side by side counts of their own for one nonce', async () => {
    const server = digestServer('alice', 'pw');
    const { transport } = mockTransport([server.handler]);
    await new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', CAL);
    await Promise.all(Array.from({ length: 6 }, (_, i) => new CalDavClient(transport, { username: 'alice', password: 'pw' }).request('PROPFIND', `${CAL}${i}/`)));
    const counts = server.seen.slice(1).map(nc);
    expect(new Set(counts).size).toBe(counts.length);
    expect([...counts].sort()).toEqual(['00000001', '00000002', '00000003', '00000004', '00000005', '00000006', '00000007']);
  });

  it('counts on when a fresh challenge repeats the nonce, so a server that refuses replays agrees', async () => {
    const used = new Set<string>();
    let refuseOnce = false;
    const { transport, log } = mockTransport([
      (req) => {
        const auth = req.headers?.Authorization ?? '';
        const challenge = { status: 401, headers: { 'www-authenticate': 'Digest realm="r", qop="auth", nonce="same", algorithm=MD5-sess' } };
        if (!auth.startsWith('Digest ')) return challenge;
        const p = parseChallenges(auth)[0].params;
        const key = `${p.get('nonce')}:${p.get('nc')}`;
        if (used.has(key)) return challenge;
        used.add(key);
        if (refuseOnce) {
          refuseOnce = false;
          return challenge;
        }
        return { status: 207, body: OK };
      },
    ]);
    await new CalDavClient(transport, { username: 'a', password: 'b' }).request('PROPFIND', CAL);
    // The server asks again with the same nonce (as Apache does for a request it will not take as it came).
    refuseOnce = true;
    expect((await new CalDavClient(transport, { username: 'a', password: 'b' }).request('PROPFIND', CAL)).status).toBe(207);
    const signed = log.filter((r) => r.headers?.Authorization?.startsWith('Digest ')).map((r) => parseChallenges(r.headers!.Authorization)[0].params);
    expect(signed.map((p) => p.get('nc'))).toEqual(['00000001', '00000002', '00000003']);
    // -sess: one client nonce for the nonce.
    expect(new Set(signed.map((p) => p.get('cnonce'))).size).toBe(1);
  });

  it('sends user names beyond ASCII as UTF-8 bytes in the quoted name', async () => {
    const server = digestServer('józef', 'hasło');
    const { transport, log } = mockTransport([server.handler]);
    expect((await new CalDavClient(transport, { username: 'józef', password: 'hasło' }).request('PROPFIND', CAL)).status).toBe(207);
    expect(log[1].headers?.Authorization).toContain('username="jÃ³zef"');
  });
});

function principalHandlerFor(home: string): Handler {
  return (req) => {
    if (req.body?.includes('current-user-principal')) {
      return { status: 207, body: ms(`<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/principals/x/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`) };
    }
    return { status: 207, body: ms(`<d:response><d:href>/principals/x/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>${home}</d:href></c:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`) };
  };
}
