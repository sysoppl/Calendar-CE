import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '@/store/settings';
import { nativeTransport } from './nativeHttp';

const { answer, platform, targets, requests } = vi.hoisted(() => ({
  answer: { current: undefined as unknown },
  platform: { current: 'android' },
  targets: [] as string[],
  requests: [] as Record<string, unknown>[],
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => platform.current },
  registerPlugin: () => ({
    request: async (options: Record<string, unknown>) => {
      requests.push(options);
      return answer.current ? answer.current : Promise.reject(new Error('timeout'));
    },
    // As OkHttp's HttpUrl writes the path: '|' escaped.
    target: async ({ url }: { url: string }) => {
      targets.push(url);
      const u = new URL(url);
      return { target: `${u.pathname}${u.search}`.replace(/\|/g, '%7C') };
    },
  }),
}));

afterEach(() => {
  useSettings.getState().update({ language: 'en' });
  answer.current = undefined;
  platform.current = 'android';
  targets.length = 0;
  requests.length = 0;
});

describe('nativeTransport', () => {
  it('says in the user\'s language that the server could not be reached', async () => {
    useSettings.getState().update({ language: 'pl' });
    await expect(nativeTransport({ method: 'PROPFIND', url: 'https://dav.example.com/cal/' })).rejects.toThrow('Nie udało się połączyć z dav.example.com (timeout).');
  });

  it('hands over the challenge of an answer 401, with user names as bytes', async () => {
    // Several header lines joined as fetch() does; a realm beyond ASCII as its UTF-8 bytes (DavHttpPlugin).
    const challenge = 'Digest realm="Kalendarz J\u00c3\u00b3zefa", qop="auth", nonce="n", Basic realm="x"';
    answer.current = { status: 401, headers: { 'www-authenticate': challenge, 'content-type': 'text/plain' }, body: '' };
    const res = await nativeTransport({ method: 'PROPFIND', url: 'https://dav.example.com/cal/' });
    expect(res.authenticate).toBe(challenge);
    expect(res.headers.get('www-authenticate')).toBe(challenge);
  });

  it('tells the plugin that the client holds a password, also for a try without it, outside the headers', async () => {
    answer.current = { status: 207, headers: {}, body: '' };
    await nativeTransport({ method: 'PROPFIND', url: 'http://dav.example.com/cal/', credentials: true, headers: { Depth: '0' } });
    await nativeTransport({ method: 'GET', url: 'http://feeds.example.com/a.ics' });
    expect(requests.map((r) => r.credentials)).toEqual([true, undefined]);
    expect(requests[0].headers).toEqual({ Depth: '0' });
  });

  it('asks the plugin for the request target only where OkHttp would write it differently, so a Digest answer names what is sent', async () => {
    const target = nativeTransport.requestTarget!;
    expect(await target('https://dav.example.com/cal/a%20b.ics?x=1')).toBe('/cal/a%20b.ics?x=1');
    expect(targets).toEqual([]);
    expect(await target('https://dav.example.com/cal/a|b.ics')).toBe('/cal/a%7Cb.ics');
    expect(targets).toEqual(['https://dav.example.com/cal/a|b.ics']);
    // No such method anywhere but on Android: the browser's form.
    platform.current = 'web';
    expect(await target('https://dav.example.com/cal/a|b.ics')).toBe('/cal/a|b.ics');
    expect(targets).toHaveLength(1);
  });
});
