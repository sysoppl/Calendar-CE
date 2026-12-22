// @vitest-environment jsdom
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs } from '@/lib/ical/events';

// New items made while their server is out of reach (src/lib/unsent.ts).

// The first start of a run also compiles the modules, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const USER = 'user1';
/** The CalDAV account the tests sync, served by the test's fake backend. */
const SERVER = { id: USER, kind: 'caldav' as const, name: 'Server', serverUrl: 'https://dav.example.org/', username: 'me', password: 'secret', useProxy: false };

function ics(uid: string, title = uid): string {
  return createEventIcs({
    uid,
    title,
    description: '',
    location: '',
    start: new Date(2026, 9, 12, 9, 0),
    end: new Date(2026, 9, 12, 10, 0),
    allDay: false,
    timezone: 'Europe/Warsaw',
    alarms: [],
    busy: true,
    attendees: [],
    categories: [],
  });
}

type Fake = import('@/lib/backend/fake').FakeBackend;

/** The app starting: fresh modules over whatever localStorage and IndexedDB hold, and the server as it is. */
async function boot({ keeps = true, server }: { keeps?: boolean; server?: Fake } = {}) {
  vi.resetModules();
  const data = await import('./data');
  const backends = await import('@/lib/backend');
  const list = await import('@/lib/unsent');
  const storage = await import('@/lib/storage');
  const { BackendError } = await import('@/lib/backend/types');
  const { FakeBackend } = await import('@/lib/backend/fake');
  const fake = new FakeBackend({ keepsUnsent: keeps });
  if (server) for (const [id, c] of server.calendars) fake.calendars.set(id, c);
  else {
    fake.addCalendar('work');
    fake.addCalendar('home');
  }
  // Every CalDAV account talks to the fake: nothing here reaches the network.
  backends.registerBackend('caldav', () => fake);
  const { useData } = data;
  await useData.getState().init();
  const state = () => useData.getState();
  const calendar = (remoteId: string) => state().calendars.find((c) => c.remoteId === remoteId)!;
  const titles = (remoteId: string) =>
    Object.values(state().objects[calendar(remoteId)?.id] ?? {})
      .map((o) => /^SUMMARY:(.*)$/m.exec(o.data)?.[1].trim())
      .sort();
  const url = (uid: string, remoteId = 'work') => fake.objectUrl(calendar(remoteId), uid);
  const network = (unreachable = true) => new BackendError('network', 'No answer', { unreachable });
  const app = {
    ...data,
    storage,
    fake,
    BackendError,
    state,
    calendar,
    titles,
    url,
    network,
    sync: (options?: { full?: boolean }) => state().syncAccount(USER, options),
    offline: () => void (fake.before = () => Promise.reject(network())),
    online: () => void (fake.before = undefined),
    create: (uid: string, title = uid, remoteId = 'work') => state().applyOps([{ type: 'create', calendarId: calendar(remoteId).id, uid, data: ics(uid, title) }]),
    update: (uid: string, title: string) => state().applyOps([{ type: 'update', url: url(uid), etag: '', data: ics(uid, title) }]),
    remove: (uid: string) => state().applyOps([{ type: 'delete', url: url(uid), etag: '' }]),
    stored: async () => (await list.loadUnsent())!,
    onServer: (remoteId = 'work') => [...fake.calendars.get(remoteId)!.objects.values()].map((o) => /^SUMMARY:(.*)$/m.exec(o.data)?.[1].trim()).sort(),
    puts: () => fake.calls.filter((c) => c.startsWith('putObject')),
    account: () => state().accounts.find((a) => a.id === USER)!,
    /** No sync of the account is under way. */
    quiet: () => vi.waitFor(() => expect(state().syncing[USER]).toBeFalsy()),
  };
  if (!state().accounts.some((a) => a.id === USER)) {
    useData.setState((s) => ({ accounts: [...s.accounts, SERVER] }));
    await app.sync();
  }
  return app;
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a new item while the server is out of reach', () => {
  it('is shown, stored and sent once the server is back', async () => {
    const a = await boot();
    a.offline();
    await a.create('e1', 'Dentist');
    expect(a.titles('work')).toEqual(['Dentist']);
    expect(Object.keys(a.state().unsent)).toEqual([a.url('e1')]);
    expect(await a.stored()).toMatchObject([{ url: a.url('e1'), calendarId: a.calendar('work').id }]);
    await expect(a.sync()).rejects.toThrow('No answer');
    expect(a.titles('work')).toEqual(['Dentist']);

    a.online();
    await a.sync();
    expect(a.onServer()).toEqual(['Dentist']);
    expect(a.titles('work')).toEqual(['Dentist']);
    expect(a.state().unsent).toEqual({});
    expect(await a.stored()).toEqual([]);
    expect(a.state().objects[a.calendar('work').id][a.url('e1')].etag).not.toBe('');
    expect(a.account().error).toBeUndefined();
  });

  it('is still there after a restart, and is sent then', async () => {
    const a = await boot();
    a.offline();
    await a.create('e1', 'Dentist');
    await a.quiet();

    const b = await boot({ server: a.fake });
    expect(b.titles('work')).toEqual(['Dentist']);
    expect(Object.keys(b.state().unsent)).toEqual([b.url('e1')]);
    await b.sync();
    expect(b.onServer()).toEqual(['Dentist']);
    expect(b.state().unsent).toEqual({});
  });

  it('is never in the stored copy of what the server has', async () => {
    const a = await boot();
    a.fake.seed('work', 's1', ics('s1', 'From the server'));
    await a.sync();
    a.offline();
    await a.create('e1', 'Dentist');
    await a.quiet();
    a.online();
    // Refused by the server: a sync that stores the calendar while the item waits.
    a.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new a.BackendError('other', 'Too large', { status: 413 });
    };
    a.fake.seed('work', 's2', ics('s2', 'Another'));
    await a.sync();
    expect(a.titles('work')).toEqual(['Another', 'Dentist', 'From the server']);
    await vi.waitFor(async () => expect((await a.storage.loadObjects(a.calendar('work').id))?.map((o) => o.url).sort()).toEqual([a.url('s1'), a.url('s2')].sort()));
  });

  it('does not ask the server again for each further item', async () => {
    const a = await boot();
    a.offline();
    await a.create('e1');
    await a.quiet();
    a.fake.calls.length = 0;
    await a.create('e2');
    await a.create('e3');
    await a.quiet();
    expect(a.puts()).toEqual([]);
    a.online();
    await a.sync();
    expect(a.onServer()).toEqual(['e1', 'e2', 'e3']);
  });

  it.each([
    ['the server refuses it', 'forbidden', false],
    ['the address itself is refused', 'network', false],
    ['the sign-in is refused', 'auth', false],
  ] as const)('is not kept when %s', async (_, code, unreachable) => {
    const a = await boot();
    a.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new a.BackendError(code, 'Refused', { unreachable });
    };
    await expect(a.create('e1')).rejects.toThrow('Refused');
    expect(a.titles('work')).toEqual([]);
    expect(await a.stored()).toEqual([]);
  });

  it('is not kept for a calendar whose backend lets none wait', async () => {
    const a = await boot({ keeps: false });
    a.offline();
    await expect(a.create('e1')).rejects.toThrow('No answer');
    expect(a.titles('work')).toEqual([]);
    expect(await a.stored()).toEqual([]);
  });

  it('fails when it cannot be stored here either', async () => {
    const a = await boot();
    a.offline();
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    await expect(a.create('e1')).rejects.toThrow();
    expect(a.titles('work')).toEqual([]);
    expect(a.state().unsent).toEqual({});
  });

  it('leaves items the server has as they are when they are changed or deleted', async () => {
    const a = await boot();
    a.fake.seed('work', 's1', ics('s1', 'Old'));
    await a.sync();
    a.offline();
    await expect(a.update('s1', 'New')).rejects.toThrow('No answer');
    await expect(a.remove('s1')).rejects.toThrow('No answer');
    expect(a.titles('work')).toEqual(['Old']);
    expect(await a.stored()).toEqual([]);
  });
});

describe('an item that waits', () => {
  it('can be changed, and goes to the server as it is then', async () => {
    const a = await boot();
    a.offline();
    await a.create('e1', 'Dentist');
    await a.update('e1', 'Dentist moved');
    expect(a.titles('work')).toEqual(['Dentist moved']);
    await a.quiet();
    a.online();
    await a.sync();
    expect(a.onServer()).toEqual(['Dentist moved']);
  });

  it('can be deleted, and nothing is left of it anywhere', async () => {
    const a = await boot();
    a.offline();
    await a.create('e1');
    await a.remove('e1');
    expect(a.titles('work')).toEqual([]);
    await a.quiet();
    a.online();
    await a.sync();
    expect(a.onServer()).toEqual([]);
    expect(await a.stored()).toEqual([]);
  });

  it('goes with its account', async () => {
    const a = await boot();
    a.offline();
    await a.create('e1');
    await a.quiet();
    await a.state().removeAccount(USER);
    expect(await a.stored()).toEqual([]);
    expect(a.state().unsent).toEqual({});
  });

  it('keeps its calendar from being deleted unless that is asked for', async () => {
    const a = await boot();
    a.offline();
    await a.create('e1');
    await a.quiet();
    // Reachable, but the item is refused: it is still only here.
    a.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new a.BackendError('other', 'No', { status: 507 });
    };
    const id = a.calendar('work').id;
    await expect(a.state().deleteCalendar(id)).rejects.toThrow('not sent yet');
    expect(a.fake.calendars.has('work')).toBe(true);
    await a.state().deleteCalendar(id, { withUnsent: true });
    expect(a.fake.calendars.has('work')).toBe(false);
    expect(await a.stored()).toEqual([]);
  });

  it('stays, with its calendar, when the calendar is gone from the server', async () => {
    const a = await boot();
    a.fake.seed('work', 's1', ics('s1'));
    await a.sync();
    a.offline();
    await a.create('e1', 'Dentist');
    await a.quiet();
    a.online();
    a.fake.calendars.delete('work');
    await a.sync();
    expect(a.titles('work')).toEqual(['Dentist']);
    expect(a.account().error).toContain('no longer on the server');
    // Moved to another calendar, it goes there, and the empty calendar goes with the next sync.
    await a.state().moveObject(a.url('e1'), a.calendar('home').id, ics('e1', 'Dentist'), 'e1');
    await a.sync();
    expect(a.onServer('home')).toEqual(['Dentist']);
    expect(a.calendar('work')).toBeUndefined();
    expect(await a.stored()).toEqual([]);
  });
});

describe('an answer that was lost', () => {
  /** Creates `uid` so that the server stores it and its answer never comes. */
  async function lost(a: Awaited<ReturnType<typeof boot>>, uid: string, title: string) {
    a.fake.after = (call) => {
      if (!call.startsWith('putObject')) return;
      a.offline();
      throw a.network();
    };
    await a.create(uid, title);
    a.fake.after = undefined;
    await a.quiet();
    expect(a.onServer()).toEqual([title]);
    expect(Object.keys(a.state().unsent)).toEqual([a.url(uid)]);
  }

  it('does not make a second item', async () => {
    const a = await boot();
    await lost(a, 'e1', 'Dentist');
    a.online();
    await a.sync();
    expect(a.onServer()).toEqual(['Dentist']);
    expect(a.titles('work')).toEqual(['Dentist']);
    expect(await a.stored()).toEqual([]);
    expect(a.account().error).toBeUndefined();
  });

  it('keeps what another device made of the item meanwhile', async () => {
    const a = await boot();
    await lost(a, 'e1', 'Dentist');
    a.fake.seed('work', 'e1', ics('e1', 'Dentist at ten'));
    a.online();
    await a.sync();
    expect(a.titles('work')).toEqual(['Dentist at ten']);
    expect(a.onServer()).toEqual(['Dentist at ten']);
  });

  it('is made good with what was changed here since', async () => {
    const a = await boot();
    await lost(a, 'e1', 'Dentist');
    await a.update('e1', 'Dentist moved');
    await a.quiet();
    a.online();
    await a.sync();
    expect(a.onServer()).toEqual(['Dentist moved']);
    expect(a.titles('work')).toEqual(['Dentist moved']);
  });

  it('is followed by the deletion made here since', async () => {
    const a = await boot();
    await lost(a, 'e1', 'Dentist');
    await a.remove('e1');
    expect(a.titles('work')).toEqual([]);
    await a.quiet();
    a.online();
    await a.sync();
    expect(a.onServer()).toEqual([]);
    expect(a.titles('work')).toEqual([]);
    expect(await a.stored()).toEqual([]);
  });

  it('never takes over an item of somebody else at the same address', async () => {
    const a = await boot();
    a.offline();
    await a.create('e1', 'Mine');
    await a.quiet();
    a.online();
    a.fake.calendars.get('work')!.objects.set(a.url('e1'), { etag: '"x"', data: ics('other', 'Theirs') });
    await a.sync();
    expect(a.onServer()).toEqual(['Theirs']);
    expect(a.titles('work')).toContain('Mine');
    expect(a.account().error).toBeTruthy();
  });
});

describe('sending', () => {
  it('keeps an item the server refuses, says so, syncs the rest and does not try it on every sync', async () => {
    const a = await boot();
    a.offline();
    await a.create('bad', 'Bad');
    await a.create('good', 'Good');
    await a.quiet();
    a.fake.before = (call) => {
      if (call.startsWith('putObject') && call.includes('bad')) throw new a.BackendError('other', 'Too large', { status: 413 });
    };
    a.fake.seed('home', 'h1', ics('h1', 'At home'));
    a.fake.calls.length = 0;
    await a.sync();
    expect(a.onServer()).toEqual(['Good']);
    expect(a.titles('home')).toEqual(['At home']);
    expect(a.titles('work')).toEqual(['Bad', 'Good']);
    expect(a.account().error).toContain('Too large');
    expect(a.puts()).toHaveLength(2);

    await a.sync();
    expect(a.puts()).toHaveLength(2);
    expect(a.account().error).toContain('Too large');
    expect(a.staleCalendars(USER)).toEqual([a.calendar('work').id]);

    // Asked for by hand, or changed: tried at once.
    a.online();
    a.retryUnsent();
    await a.sync();
    expect(a.onServer()).toEqual(['Bad', 'Good']);
    expect(a.account().error).toBeUndefined();
  });

  it('stops at a refused sign-in, so that a wrong password is not tried once per item', async () => {
    const a = await boot();
    a.offline();
    for (const uid of ['e1', 'e2', 'e3']) await a.create(uid);
    await a.quiet();
    a.fake.calls.length = 0;
    a.fake.before = (call) => {
      if (call.startsWith('putObject')) throw new a.BackendError('auth', 'Sign-in failed', { status: 401 });
    };
    await expect(a.sync()).rejects.toThrow('Sign-in failed');
    expect(a.puts()).toHaveLength(1);
    expect(a.titles('work')).toEqual(['e1', 'e2', 'e3']);
    expect(await a.stored()).toHaveLength(3);
  });

  it('sends nothing to a calendar that became read-only', async () => {
    const a = await boot();
    a.offline();
    await a.create('e1');
    await a.quiet();
    a.online();
    a.fake.calendars.get('work')!.info.readOnly = true;
    a.fake.calls.length = 0;
    await a.sync();
    expect(a.puts()).toEqual([]);
    expect(a.titles('work')).toEqual(['e1']);
    expect(a.account().error).toBeTruthy();
    // It may still be deleted here; a server that will not have it deleted there has the last word.
    await a.remove('e1');
    await a.quiet();
    await a.sync();
    expect(a.titles('work')).toEqual([]);
    expect(await a.stored()).toEqual([]);
    expect(a.account().error).toBeUndefined();
  });

  it('shows an item again whose deletion the server refuses', async () => {
    const a = await boot();
    a.fake.after = (call) => {
      if (!call.startsWith('putObject')) return;
      a.offline();
      throw a.network();
    };
    await a.create('e1');
    a.fake.after = undefined;
    await a.remove('e1');
    await a.quiet();
    a.fake.before = (call) => {
      if (call.startsWith('deleteObject')) throw new a.BackendError('forbidden', 'No', { status: 403 });
    };
    await a.sync();
    await a.sync();
    expect(a.titles('work')).toEqual(['e1']);
    expect(await a.stored()).toEqual([]);
    expect(a.account().error).toBeUndefined();
  });

  it('sends a change made while the item was on its way after it', async () => {
    const a = await boot();
    a.offline();
    await a.create('e1', 'First');
    await a.quiet();
    a.online();
    let changed = false;
    a.fake.after = async (call) => {
      if (!call.startsWith('putObject create') || changed) return;
      changed = true;
      await a.update('e1', 'Second');
    };
    await a.sync();
    await a.quiet();
    await vi.waitFor(async () => expect(await a.stored()).toEqual([]));
    expect(a.onServer()).toEqual(['Second']);
    expect(a.titles('work')).toEqual(['Second']);
  });
});

describe('several items at once', () => {
  it('are all taken back when one of them fails', async () => {
    const a = await boot();
    a.fake.seed('work', 's1', ics('s1', 'Old'));
    await a.sync();
    a.offline();
    const calendarId = a.calendar('work').id;
    await expect(
      a.state().applyOps([
        { type: 'create', calendarId, uid: 'e1', data: ics('e1') },
        { type: 'update', url: a.url('s1'), etag: '', data: ics('s1', 'New') },
      ]),
    ).rejects.toThrow();
    expect(a.titles('work')).toEqual(['Old']);
    expect(Object.values(a.state().unsent).filter((i) => !i.gone)).toEqual([]);
    await a.quiet();
    a.online();
    await a.sync();
    expect(a.onServer()).toEqual(['Old']);
  });
});

describe('the stored list', () => {
  it('survives two edits at the same time, and what is no item in it is left out', async () => {
    const { editUnsent, loadUnsent } = await import('@/lib/unsent');
    const item = (url: string) => ({ url, calendarId: 'u|c', data: 'x' });
    await Promise.all([editUnsent((l) => [...l, item('1')]), editUnsent((l) => [...l, item('2')]), editUnsent((l) => [...l, item('3')])]);
    expect((await loadUnsent())!.map((i) => i.url)).toEqual(['1', '2', '3']);
  });
});
