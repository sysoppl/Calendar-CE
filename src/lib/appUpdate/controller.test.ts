import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VersionAnswer } from './answer';
import type { UpdateChannel } from './channel';
import { APP_UPDATE_TIMING, INITIAL_APP_UPDATE, createAppUpdate, useAppUpdate, type AppUpdateController, type AppUpdateEnvironment } from './controller';
import { RELOAD_MARK_KEY } from './reload';

function memorySession(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

interface Rig {
  env: AppUpdateEnvironment;
  controller: AppUpdateController;
  answer: { current: VersionAnswer | null };
  fetchAnswer: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
  safe: { current: boolean };
  /** Work the person started (moving data), as `unfinished` reads it. */
  unfinished: { current: boolean };
  online: { current: boolean };
  session: ReturnType<typeof memorySession>;
  wake: () => void;
  listen: ReturnType<typeof vi.fn>;
  unlisten: ReturnType<typeof vi.fn>;
  /** Tells the controller that what `safeToReload` reads may have changed, as the page's watch does. */
  changed: () => void;
  watching: () => boolean;
  cacheKeys: string[];
  unregister: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  /** Work under way as `workDone` sees it: set a gate, and the wait ends when it opens. */
  work: { gate: Promise<void> | null };
  workDone: ReturnType<typeof vi.fn>;
}

let rig: Rig | null = null;

const ANDROID_VERSION_URL = 'https://calendar.example.com/version.json';

function start(channel: UpdateChannel, options: { current?: string; answer?: VersionAnswer | null; session?: ReturnType<typeof memorySession> | null } = {}): Rig {
  const answer = { current: options.answer === undefined ? { version: '1.16.0' } : options.answer };
  const safe = { current: true };
  const unfinished = { current: false };
  const online = { current: true };
  const session = options.session === null ? null : (options.session ?? memorySession());
  let wake = () => {};
  const unlisten = vi.fn();
  let changed: (() => void) | null = null;
  const listen = vi.fn((fn: () => void) => {
    wake = fn;
    return unlisten;
  });
  const cacheKeys = ['calendar-shell-1.16.0-0123456789', 'other'];
  const unregister = vi.fn(async () => true);
  const update = vi.fn(async () => {});
  const fetchAnswer = vi.fn(async () => answer.current);
  const reload = vi.fn();
  const work: { gate: Promise<void> | null } = { gate: null };
  const workDone = vi.fn(async (_timeoutMs: number) => {
    if (work.gate) await work.gate;
  });
  const env: AppUpdateEnvironment = {
    channel,
    current: options.current ?? '1.16.0',
    versionUrl: channel === 'android' ? ANDROID_VERSION_URL : '/version.json',
    fetchAnswer,
    safeToReload: () => safe.current,
    unfinished: () => unfinished.current,
    session: session as unknown as Storage | null,
    reload,
    shell: {
      caches: { keys: async () => [...cacheKeys], delete: async (key: string) => cacheKeys.splice(cacheKeys.indexOf(key), 1).length > 0 },
      serviceWorker: { getRegistrations: async () => [{ unregister, update } as unknown as ServiceWorkerRegistration] },
    },
    online: () => online.current,
    workDone,
    listen,
    watchSafety: (fn) => {
      expect(changed).toBeNull();
      changed = fn;
      return () => (changed = null);
    },
  };
  const controller = createAppUpdate(env);
  rig = {
    env,
    controller,
    answer,
    fetchAnswer,
    reload,
    safe,
    unfinished,
    online,
    session: session!,
    wake: () => wake(),
    listen,
    unlisten,
    changed: () => changed?.(),
    watching: () => changed !== null,
    cacheKeys,
    unregister,
    update,
    work,
    workDone,
  };
  return rig;
}

/** Lets the first ask (and what follows it, the settle wait included) run. */
async function settle() {
  await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.settleMs + 10);
}

beforeEach(() => {
  vi.useFakeTimers();
  useAppUpdate.setState({ ...INITIAL_APP_UPDATE }, true);
});

afterEach(() => {
  rig?.controller.stop();
  rig = null;
  vi.useRealTimers();
});

describe('the browser', () => {
  it('stays unlocked on the newest version', async () => {
    const r = start('web');
    await settle();
    expect(r.fetchAnswer).toHaveBeenCalledWith('/version.json');
    expect(useAppUpdate.getState()).toMatchObject({ channel: 'web', locked: false });
    expect(r.reload).not.toHaveBeenCalled();
  });

  it('loads itself again by itself when nothing is open, once, after asking the worker for the new one', async () => {
    const r = start('web', { answer: { version: '1.16.1' } });
    await vi.advanceTimersByTimeAsync(0);
    // Locked at once, busy, while writes under way land.
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, busy: true, latest: '1.16.1' });
    expect(r.reload).not.toHaveBeenCalled();
    await settle();
    expect(r.session.values.get(RELOAD_MARK_KEY)).toBe('1.16.1');
    expect(r.update).toHaveBeenCalledOnce();
    expect(r.reload).toHaveBeenCalledOnce();
    // The automatic load leaves the user's caches and the worker alone.
    expect(r.cacheKeys).toHaveLength(2);
    expect(r.unregister).not.toHaveBeenCalled();
  });

  it('after a load that brought the old bundle again, shows the button instead of loading in a loop', async () => {
    const r = start('web', { answer: { version: '1.16.1' }, session: memorySession({ [RELOAD_MARK_KEY]: '1.16.1' }) });
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, busy: false, latest: '1.16.1' });
    expect(r.reload).not.toHaveBeenCalled();
    // The button clears the app shell's caches and the worker first, so the next load comes from the server.
    await r.controller.update();
    expect(r.cacheKeys).toEqual(['other']);
    expect(r.unregister).toHaveBeenCalledOnce();
    expect(r.reload).toHaveBeenCalledOnce();
  });

  it('drops the offline copy of the app only when the server has just said again that it has the newer version', async () => {
    const r = start('web', { answer: { version: '1.16.1' }, session: memorySession({ [RELOAD_MARK_KEY]: '1.16.1' }) });
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, busy: false, latest: '1.16.1' });
    // Offline: without the worker and its caches the page would load to the browser's error page and
    // stay there. It loads again with them, and the copy they keep starts (a start that cannot ask is not locked).
    r.online.current = false;
    await r.controller.update();
    expect(r.fetchAnswer).toHaveBeenCalledOnce();
    expect(r.cacheKeys).toHaveLength(2);
    expect(r.unregister).not.toHaveBeenCalled();
    expect(r.reload).toHaveBeenCalledOnce();
  });

  it('keeps the offline copy when the server does not answer the button either', async () => {
    const r = start('web', { answer: { version: '1.16.1' }, session: memorySession({ [RELOAD_MARK_KEY]: '1.16.1' }) });
    await settle();
    // Online, but the server is down, or a Wi-Fi login page answers in its place.
    r.answer.current = null;
    await r.controller.update();
    expect(r.fetchAnswer).toHaveBeenCalledTimes(2);
    expect(r.cacheKeys).toHaveLength(2);
    expect(r.unregister).not.toHaveBeenCalled();
    expect(r.reload).toHaveBeenCalledOnce();
    expect(r.session.values.get(RELOAD_MARK_KEY)).toBe('1.16.1');
  });

  it('unlocks rather than loads when the server went back to this version before the button was pressed', async () => {
    const r = start('web', { answer: { version: '1.16.1' }, session: memorySession({ [RELOAD_MARK_KEY]: '1.16.1' }) });
    await settle();
    r.answer.current = { version: '1.16.0' };
    await r.controller.update();
    expect(r.reload).not.toHaveBeenCalled();
    expect(r.cacheKeys).toHaveLength(2);
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: false, busy: false, latest: null });
  });

  it('lets a write that started during the pause land before it loads by itself', async () => {
    const r = start('web', { answer: { version: '1.16.1' } });
    let land!: () => void;
    r.work.gate = new Promise<void>((resolve) => (land = resolve));
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, busy: true });
    expect(r.workDone).toHaveBeenCalledWith(APP_UPDATE_TIMING.workWaitMs);
    expect(r.reload).not.toHaveBeenCalled();
    land();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.reload).toHaveBeenCalledOnce();
  });

  it("waits with the lock's button too until what is being written has landed", async () => {
    const r = start('web', { answer: { version: '1.16.1' }, session: memorySession({ [RELOAD_MARK_KEY]: '1.16.1' }) });
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, busy: false });
    let land!: () => void;
    r.work.gate = new Promise<void>((resolve) => (land = resolve));
    const pressed = r.controller.update();
    await vi.advanceTimersByTimeAsync(0);
    expect(useAppUpdate.getState().busy).toBe(true);
    expect(r.reload).not.toHaveBeenCalled();
    expect(r.unregister).not.toHaveBeenCalled();
    land();
    await pressed;
    expect(r.reload).toHaveBeenCalledOnce();
  });

  it('never covers what is open: no lock while it is, a notice instead', async () => {
    const r = start('web', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true, latest: '1.16.1', busy: false });
    expect(r.reload).not.toHaveBeenCalled();
    // The lock's button is not there to press.
    await r.controller.update();
    expect(r.reload).not.toHaveBeenCalled();
    // Typing, closing a field: still open, still waiting, never a reload.
    r.changed();
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true });
    expect(r.reload).not.toHaveBeenCalled();
  });

  it('locks and loads the new version the moment what was open is saved or closed', async () => {
    const r = start('web', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    expect(r.watching()).toBe(true);
    r.safe.current = true;
    r.changed();
    await vi.advanceTimersByTimeAsync(0);
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, waiting: false, busy: true });
    await settle();
    expect(r.session.values.get(RELOAD_MARK_KEY)).toBe('1.16.1');
    expect(r.reload).toHaveBeenCalledOnce();
    // Nothing is watched any more.
    expect(r.watching()).toBe(false);
  });

  it('locks anyway once the grace time is over, and loads by itself as soon as that is safe', async () => {
    expect(APP_UPDATE_TIMING.graceMs).toBe(10 * 60_000);
    const r = start('web', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.graceMs - 60_000);
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, waiting: false, busy: false });
    // Covered, not thrown away: no reload while it is still open; only the button would.
    expect(r.reload).not.toHaveBeenCalled();
    r.changed();
    await settle();
    expect(r.reload).not.toHaveBeenCalled();
    r.safe.current = true;
    r.changed();
    await settle();
    expect(r.reload).toHaveBeenCalledOnce();
  });

  it('lets the button load the new version once the lock covers what is open', async () => {
    const r = start('web', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.graceMs);
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, busy: false });
    await r.controller.update();
    expect(r.reload).toHaveBeenCalledOnce();
    expect(r.watching()).toBe(false);
  });

  it('offers, once, to go back to what the lock came over, and loads as soon as that is saved or closed', async () => {
    expect(APP_UPDATE_TIMING.backMs).toBe(5 * 60_000);
    const r = start('web', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.graceMs);
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, canGoBack: true });
    r.controller.goBack();
    // Back to the editor, with the notice.
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true, canGoBack: false });
    expect(r.watching()).toBe(true);
    // Typing on: still the notice.
    r.changed();
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true });
    // Saved and closed: the lock, and the new version.
    r.safe.current = true;
    r.changed();
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, canGoBack: false });
    expect(r.reload).toHaveBeenCalledOnce();
  });

  it('brings the lock back when the way back is over, without offering it again', async () => {
    const r = start('web', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.graceMs);
    r.controller.goBack();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.backMs - 1000);
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true });
    // A periodic ask meanwhile changes nothing.
    await r.controller.check();
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, waiting: false, canGoBack: false });
    r.controller.goBack();
    expect(useAppUpdate.getState().locked).toBe(true);
    expect(r.reload).not.toHaveBeenCalled();
  });

  it('never covers data being moved between accounts, however long it runs, and loads once it is over', async () => {
    const r = start('web', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    r.unfinished.current = true;
    await settle();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.graceMs * 3);
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true });
    await r.controller.check();
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true });
    expect(r.reload).not.toHaveBeenCalled();
    // Done (the dialog still shows its result): the grace time is long over, so the lock, which offers the way back.
    r.unfinished.current = false;
    r.changed();
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, canGoBack: true });
    expect(r.reload).not.toHaveBeenCalled();
    r.safe.current = true;
    r.changed();
    await settle();
    expect(r.reload).toHaveBeenCalledOnce();
  });

  it('gives way to a move started on the way back, and its button loads nothing while it runs', async () => {
    const r = start('web', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.graceMs);
    r.controller.goBack();
    // "Move my data" started within the way back: its end brings no lock over it.
    r.unfinished.current = true;
    r.changed();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.backMs * 2);
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true });
    // A lock that is up when the work starts (no word of it reached the watch) gives way at the button.
    useAppUpdate.setState({ locked: true, waiting: false });
    await r.controller.update();
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true, busy: false });
    expect(r.reload).not.toHaveBeenCalled();
    r.unfinished.current = false;
    r.safe.current = true;
    r.changed();
    await settle();
    expect(r.reload).toHaveBeenCalledOnce();
  });

  it('offers no way back from a lock over nothing open', async () => {
    const r = start('web', { answer: { version: '1.16.1' }, session: memorySession({ [RELOAD_MARK_KEY]: '1.16.1' }) });
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, canGoBack: false });
    r.controller.goBack();
    expect(useAppUpdate.getState().locked).toBe(true);
  });

  it('forgets the wait when the server goes back to this version', async () => {
    const r = start('web', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    r.answer.current = { version: '1.16.0' };
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.intervalMs);
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: false, latest: null });
    expect(r.watching()).toBe(false);
    // Nor does the grace time of the version that went lock later.
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.graceMs);
    expect(useAppUpdate.getState().locked).toBe(false);
  });

  it('does not load by itself where the tab cannot note that it did', async () => {
    const r = start('web', { answer: { version: '1.16.1' }, session: null });
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, busy: false });
    expect(r.reload).not.toHaveBeenCalled();
  });

  it('forgets the mark once this copy is the version it was for', async () => {
    const session = memorySession({ [RELOAD_MARK_KEY]: '1.16.1' });
    start('web', { current: '1.16.1', answer: { version: '1.16.1' }, session });
    await settle();
    expect(session.values.has(RELOAD_MARK_KEY)).toBe(false);
    expect(useAppUpdate.getState().locked).toBe(false);
  });

  it('is never locked by an answer it cannot read, nor while offline', async () => {
    const r = start('web', { answer: null });
    await settle();
    expect(useAppUpdate.getState().locked).toBe(false);
    r.online.current = false;
    r.answer.current = { version: '9.0.0' };
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.intervalMs);
    expect(r.fetchAnswer).toHaveBeenCalledTimes(1);
    expect(useAppUpdate.getState().locked).toBe(false);
  });

  it('keeps the lock through answers it cannot read, and lifts it on a well-formed one that is not newer', async () => {
    // Loaded for it once already: the lock waits for the button.
    const r = start('web', { answer: { version: '1.16.1' }, session: memorySession({ [RELOAD_MARK_KEY]: '1.16.1' }) });
    await settle();
    expect(useAppUpdate.getState().locked).toBe(true);
    r.answer.current = null;
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.intervalMs);
    expect(useAppUpdate.getState().locked).toBe(true);
    // The server went back to this version (a release rolled back).
    r.answer.current = { version: '1.16.0' };
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.intervalMs);
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, latest: null });
  });

  it('asks on start, on waking at most once a minute, and every 15 minutes', async () => {
    const r = start('web');
    await settle();
    expect(r.fetchAnswer).toHaveBeenCalledTimes(1);
    r.wake();
    await settle();
    expect(r.fetchAnswer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.gapMs);
    r.wake();
    await settle();
    expect(r.fetchAnswer).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.intervalMs);
    expect(r.fetchAnswer).toHaveBeenCalledTimes(3);
  });

  it('asks once at a time', async () => {
    const r = start('web');
    let release = () => {};
    r.fetchAnswer.mockImplementation(() => new Promise((resolve) => (release = () => resolve({ version: '1.16.0' }))));
    await settle();
    const first = r.controller.check();
    const second = r.controller.check();
    expect(second).toBe(first);
    release();
    await first;
  });

  it('stops asking and listening when stopped', async () => {
    const r = start('web');
    await settle();
    r.controller.stop();
    expect(r.unlisten).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.intervalMs * 3);
    expect(r.fetchAnswer).toHaveBeenCalledTimes(1);
  });
});

describe('the Android app built with a server', () => {
  it('asks that server and locks for a newer version, which it never loads itself', async () => {
    const r = start('android');
    await settle();
    expect(r.fetchAnswer).toHaveBeenCalledWith(ANDROID_VERSION_URL);
    expect(useAppUpdate.getState()).toMatchObject({ channel: 'android', locked: false });
    r.answer.current = { version: '1.16.1' };
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.intervalMs);
    expect(useAppUpdate.getState()).toMatchObject({ channel: 'android', locked: true, latest: '1.16.1', busy: false });
    // The lock links the download; nothing is loaded, cleared or unregistered.
    await r.controller.update();
    expect(r.reload).not.toHaveBeenCalled();
    expect(r.unregister).not.toHaveBeenCalled();
    expect(r.session.values.has(RELOAD_MARK_KEY)).toBe(false);
  });

  it('unlocks once the server says this is the newest version again', async () => {
    const r = start('android', { answer: { version: '1.17.0' } });
    await settle();
    expect(useAppUpdate.getState().locked).toBe(true);
    r.answer.current = { version: '1.16.0' };
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.intervalMs);
    expect(useAppUpdate.getState().locked).toBe(false);
  });

  it('offers the way back over what is open too, and locks again once that is closed', async () => {
    const r = start('android', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.graceMs);
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, canGoBack: true });
    r.controller.goBack();
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true });
    r.safe.current = true;
    r.changed();
    await vi.advanceTimersByTimeAsync(0);
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, waiting: false, canGoBack: false });
    // Nothing is watched or timed any more: the lock stays as it is.
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.backMs);
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, canGoBack: false });
  });

  it('waits for what is open before it locks, as the browser does', async () => {
    const r = start('android', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true, latest: '1.16.1' });
    r.safe.current = true;
    r.changed();
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, waiting: false });
    expect(r.watching()).toBe(false);
    expect(r.reload).not.toHaveBeenCalled();
  });

  it('never locks over data being moved between accounts, and locks once it is over', async () => {
    const r = start('android', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    r.unfinished.current = true;
    await settle();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.graceMs * 2);
    expect(useAppUpdate.getState()).toMatchObject({ locked: false, waiting: true });
    r.unfinished.current = false;
    r.safe.current = true;
    r.changed();
    await settle();
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, waiting: false });
    expect(r.reload).not.toHaveBeenCalled();
  });

  it('locks anyway once the grace time is over', async () => {
    const r = start('android', { answer: { version: '1.16.1' } });
    r.safe.current = false;
    await settle();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.graceMs);
    expect(useAppUpdate.getState()).toMatchObject({ locked: true, waiting: false, latest: '1.16.1' });
    expect(r.watching()).toBe(false);
    expect(r.reload).not.toHaveBeenCalled();
  });
});

describe('a copy with nothing to ask', () => {
  it('asks nothing, listens to nothing, and never locks', async () => {
    const r = start('none', { answer: { version: '9.0.0' } });
    await settle();
    await vi.advanceTimersByTimeAsync(APP_UPDATE_TIMING.intervalMs * 2);
    r.wake();
    await settle();
    expect(r.fetchAnswer).not.toHaveBeenCalled();
    expect(r.listen).not.toHaveBeenCalled();
    expect(useAppUpdate.getState()).toMatchObject({ channel: 'none', locked: false });
  });
});
