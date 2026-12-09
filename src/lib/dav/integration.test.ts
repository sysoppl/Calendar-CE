// @vitest-environment jsdom
// Live test against a real CalDAV server. Skipped unless configured:
//   CALDAV_TEST_URL=http://127.0.0.1:5232/ CALDAV_TEST_USER=alice CALDAV_TEST_PASS=secret npm test
// Optional:
//   CALDAV_TEST_AUTH=digest|basic     how the server takes the password, which the client has to find out
//   CALDAV_TEST_PROXY=1               through the app's proxy (server/davProxy.mjs), started here
//   CALDAV_TEST_USER2, CALDAV_TEST_PASS2   a second account, e.g. a user name beyond ASCII
//   CALDAV_TEST_NONCE_LIFETIME=5      seconds a Digest nonce of the server lives (Apache's AuthDigestNonceLifetime)
//   CALDAV_TEST_SWITCH=1              with CALDAV_TEST_AUTH=digest: the app's store adds the account, then waits
//                                     (up to 3 minutes) for the server to be switched to Basic by hand, then
//                                     syncs, removes the account and adds it again, all in one run
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDavProxy } from '../../../server/davProxy.mjs';
import { forgetDavAuth, parseChallenges } from './auth';
import { CalDavClient } from './client';
import { directTransport, proxyTransport, type Transport } from './transport';
import { createEventIcs, expandEvent, updateEvent } from '../ical/events';
import { createTaskIcs, emptyTask, readTask, setTaskCompleted } from '../ical/tasks';
import { parseObject } from '../ical/parse';

const url = process.env.CALDAV_TEST_URL;
const user = process.env.CALDAV_TEST_USER ?? '';
const pass = process.env.CALDAV_TEST_PASS ?? '';
const auth = process.env.CALDAV_TEST_AUTH;
const user2 = process.env.CALDAV_TEST_USER2;
const pass2 = process.env.CALDAV_TEST_PASS2 ?? '';
const nonceLifetime = Number(process.env.CALDAV_TEST_NONCE_LIFETIME ?? 0);
const switching = process.env.CALDAV_TEST_SWITCH === '1';

describe.skipIf(!url)('CalDAV server integration', () => {
  let transport: Transport = directTransport;
  let proxy: Server | undefined;
  /** How each request signed in ('-' for not at all), and its status. */
  const sent: { scheme: string; status: number }[] = [];
  const recorded: Transport = async (req) => {
    const res = await transport(req);
    sent.push({ scheme: req.headers?.Authorization?.split(' ')[0] ?? '-', status: res.status });
    return res;
  };
  const clientFor = (username: string, password: string, options?: { auth?: 'digest' }) => new CalDavClient(recorded, { username, password }, options);

  beforeAll(async () => {
    if (process.env.CALDAV_TEST_PROXY !== '1') return;
    const handle = createDavProxy({ allowPrivate: true, log: false });
    proxy = createServer((req, res) => {
      void handle(req, res).then((handled) => {
        if (!handled) res.writeHead(404).end();
      });
    });
    await new Promise<void>((resolve) => proxy!.listen(0, '127.0.0.1', resolve));
    transport = proxyTransport(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}/dav-proxy`);
  });

  afterAll(() => {
    proxy?.closeAllConnections();
    proxy?.close();
  });

  it('runs a full lifecycle: discover, create calendar, sync, edit, delete', async () => {
    const client = clientFor(user, pass);
    const info = await client.discover(url!);
    expect(info.homeUrl).toMatch(/^https?:\/\//);
    if (auth) expect(info.auth).toBe(auth === 'digest' ? 'digest' : undefined);

    const calUrl = await client.createCalendar(info.homeUrl, { displayName: 'Calendar test', color: '#069C8DFF', components: ['VEVENT', 'VTODO'] });
    try {
      const cals = await client.listCalendars(info.homeUrl);
      const cal = cals.find((c) => c.url.replace(/\/$/, '') === calUrl.replace(/\/$/, ''));
      expect(cal).toMatchObject({ displayName: 'Calendar test', color: '#069c8d' });
      expect(cal!.components).toEqual(expect.arrayContaining(['VEVENT', 'VTODO']));

      // Create a recurring event.
      const uid = `itest-${Date.now()}@calendar.example.org`;
      const ics = createEventIcs({
        uid,
        title: 'Integration standup',
        description: 'zażółć gęślą jaźń',
        location: 'Room 1',
        start: new Date(2026, 9, 12, 9, 0),
        end: new Date(2026, 9, 12, 9, 15),
        allDay: false,
        timezone: 'Europe/Warsaw',
        rrule: { freq: 'WEEKLY', interval: 1, byDay: ['MO', 'WE'] },
        alarms: [10],
        busy: true,
        attendees: [],
        categories: [],
      });
      const objUrl = new URL(`${uid}.ics`, calUrl).toString();
      const etag1 = await client.putObject(objUrl, ics);

      const refs = await client.listObjects(calUrl);
      expect(refs).toHaveLength(1);
      const [fetched] = await client.multiget(calUrl, refs.map((r) => r.url));
      expect(fetched.data).toContain('zażółć gęślą jaźń');
      const etag = etag1 ?? fetched.etag;

      // Initial sync token, then edit a single occurrence and sync incrementally.
      const before = (await client.getCalendar(calUrl))!;
      const obj = parseObject({ url: objUrl, etag, calendarId: 'c', data: fetched.data })!;
      const occs = expandEvent(obj, new Date(2026, 9, 12), new Date(2026, 9, 19));
      expect(occs.map((o) => o.start.getDate())).toEqual([12, 14]);
      const [op] = updateEvent(obj, occs[1], { ...occs[1], ...{ uid, title: 'Moved standup', description: '', location: '', start: new Date(2026, 9, 14, 11), end: new Date(2026, 9, 14, 11, 30), allDay: false, timezone: 'Europe/Warsaw', alarms: [], busy: true, attendees: [], categories: [] } }, 'single');
      await client.putObject(objUrl, (op as { data: string }).data, 'update', etag);

      if (before.syncToken) {
        const delta = await client.syncCollection(calUrl, before.syncToken);
        expect(delta?.changed.map((c) => c.url)).toEqual([objUrl]);
      }

      const again = (await client.multiget(calUrl, [objUrl]))[0];
      const updated = parseObject({ url: objUrl, etag: again.etag, calendarId: 'c', data: again.data })!;
      const titles = expandEvent(updated, new Date(2026, 9, 12), new Date(2026, 9, 19)).map((o) => o.title);
      expect(titles).toEqual(['Integration standup', 'Moved standup']);

      // Stale etag must be rejected.
      await expect(client.putObject(objUrl, again.data, 'update', '"stale"')).rejects.toMatchObject({ status: 412 });

      // Tasks.
      const task = emptyTask({ title: 'Integration task', due: new Date(2026, 9, 20) });
      const taskUrl = new URL(`${task.uid}.ics`, calUrl).toString();
      await client.putObject(taskUrl, createTaskIcs(task));
      const taskObj = (await client.getObject(taskUrl))!;
      const parsedTask = parseObject({ url: taskUrl, etag: taskObj.etag, calendarId: 'c', data: taskObj.data })!;
      await client.putObject(taskUrl, setTaskCompleted(parsedTask, true), 'update', taskObj.etag);
      const doneObj = (await client.getObject(taskUrl))!;
      expect(readTask(parseObject({ url: taskUrl, etag: doneObj.etag, calendarId: 'c', data: doneObj.data })!)?.completed).toBe(true);

      // Rename + recolour.
      await client.updateCalendar(calUrl, { displayName: 'Renamed', color: '#E83557FF' });
      expect(await client.getCalendar(calUrl)).toMatchObject({ displayName: 'Renamed', color: '#e83557' });

      // Delete.
      await client.deleteObject(objUrl, again.etag);
      expect((await client.listObjects(calUrl)).map((r) => r.url)).toEqual([taskUrl]);
    } finally {
      await client.deleteCalendar(calUrl);
    }
    // A Digest server over plain http whose challenge the app reads never gets Basic; one challenge, then no more round trips.
    if (auth === 'digest' && url!.startsWith('http:')) expect(sent.filter((r) => r.scheme === 'Basic')).toEqual([]);
    if (auth && !nonceLifetime) expect(sent.filter((r) => r.status === 401)).toHaveLength(1);
    console.info(`requests: ${sent.length}, ${sent.map((r) => `${r.scheme}:${r.status}`).join(' ')}`);
  }, 30000);

  it('rejects bad credentials with a clear error', async () => {
    const bad = clientFor(user, 'wrong');
    await expect(bad.discover(url!)).rejects.toMatchObject({ status: 401, message: 'Sign-in failed. Check the username and password.' });
  });

  it.skipIf(auth !== 'digest')('signs in with Digest from the start for an account that keeps it, as after a restart', async () => {
    forgetDavAuth();
    const info = await clientFor(user, pass, { auth: 'digest' }).discover(url!);
    expect(info.auth).toBe('digest');
  });

  it.skipIf(auth !== 'basic')('refuses to send Basic over plain http for an account known to take Digest, and sends it over https', async () => {
    forgetDavAuth();
    if (url!.startsWith('http:')) {
      await expect(clientFor(user, pass, { auth: 'digest' }).discover(url!)).rejects.toMatchObject({ reason: 'downgrade' });
    } else {
      const learned: string[] = [];
      expect(await new CalDavClient(recorded, { username: user, password: pass }, { auth: 'digest', onAuth: (s) => learned.push(s) }).discover(url!)).not.toHaveProperty('auth');
      expect(learned).toEqual(['basic']);
    }
  });

  it.skipIf(!switching || auth !== 'digest')(
    'refuses a server switched from Digest to Basic over plain http until the account is removed and added again, in one run of the app',
    async () => {
      // The app's own store, in this process: what Settings does, without a restart in between.
      vi.stubGlobal('indexedDB', new IDBFactory());
      localStorage.clear();
      forgetDavAuth();
      vi.resetModules();
      vi.doMock('@/lib/platform', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/platform')>()), isNative: false, transportFor: () => recorded }));
      const { useData } = await import('@/store/data');
      await useData.getState().init();
      const input = { serverUrl: url!, username: user, password: pass, useProxy: process.env.CALDAV_TEST_PROXY === '1' };
      const account = await useData.getState().addCalDavAccount(input);
      expect(account.davAuth).toBe('digest');

      console.info('CALDAV_TEST_SWITCH: switch the server to Basic now');
      for (let i = 0; ; i++) {
        const probe = await transport({ method: 'PROPFIND', url: account.homeUrl!, headers: { Depth: '0' } });
        const offered = parseChallenges(probe.authenticate).map((c) => c.scheme);
        if (probe.status === 401 && offered.includes('basic') && !offered.includes('digest')) break;
        if (i > 180) throw new Error('The server was not switched to Basic');
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      console.info('CALDAV_TEST_SWITCH: the server takes Basic now');

      const at = sent.length;
      await useData
        .getState()
        .syncAccount(account.id)
        .catch(() => undefined);
      const synced = useData.getState().accounts.find((a) => a.id === account.id)!;
      if (url!.startsWith('http:')) {
        // Refused, the password not sent; not a wrong password, so it is not asked for again.
        expect(synced).toMatchObject({ errorCode: 'forbidden', error: expect.stringContaining('Basic instead of Digest') });
        expect(sent.slice(at).filter((r) => r.scheme === 'Basic')).toEqual([]);
      } else {
        // Over https Basic is taken, and the account forgets Digest.
        expect(synced.error).toBeUndefined();
        expect(synced.davAuth).toBeUndefined();
      }

      // Remove account, then Add CalDAV account with the same address, user and password.
      await useData.getState().removeAccount(account.id);
      const removedAt = sent.length;
      const again = await useData.getState().addCalDavAccount(input);
      expect(again.davAuth).toBeUndefined();
      expect(useData.getState().accounts.find((a) => a.id === again.id)?.error).toBeUndefined();
      expect(sent.slice(removedAt).some((r) => r.scheme === 'Basic' && r.status === 207)).toBe(true);
      await useData.getState().removeAccount(again.id);
      console.info(`switch: ${sent.slice(at).map((r) => `${r.scheme}:${r.status}`).join(' ')}`);
      vi.doUnmock('@/lib/platform');
      vi.unstubAllGlobals();
    },
    240_000,
  );

  it.skipIf(auth !== 'digest' || !nonceLifetime)('signs again with the next nonce once the old one is stale, which is no wrong password', async () => {
    const client = clientFor(user, pass);
    const info = await client.discover(url!);
    await new Promise((resolve) => setTimeout(resolve, (nonceLifetime + 1) * 1000));
    const before = sent.length;
    await client.listCalendars(info.homeUrl);
    expect(sent.slice(before).map((r) => r.status)).toEqual([401, 207]);
  }, 30000);

  it.skipIf(!user2)('signs in a second account, also with a user name beyond ASCII', async () => {
    const client = clientFor(user2!, pass2);
    const info = await client.discover(url!);
    if (auth) expect(info.auth).toBe(auth === 'digest' ? 'digest' : undefined);
    const calUrl = await client.createCalendar(info.homeUrl, { displayName: 'Zażółć', components: ['VEVENT'] });
    try {
      expect((await client.listCalendars(info.homeUrl)).map((c) => c.displayName)).toContain('Zażółć');
    } finally {
      await client.deleteCalendar(calUrl);
    }
  });
});
