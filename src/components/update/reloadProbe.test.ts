// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useData } from '@/store/data';
import { beginWrite, usePendingWrites } from '@/store/pendingWrites';
import { asUnfinished, beginUnfinished } from '@/store/unfinishedWork';
import { safeToReload } from '@/lib/appUpdate/reload';
import { readReloadProbe, watchReloadProbe, whenWorkDone } from './reloadProbe';

beforeEach(() => {
  usePendingWrites.setState({ count: 0 }, true);
  vi.useFakeTimers();
});

afterEach(() => {
  usePendingWrites.setState({ count: 0 }, true);
  vi.useRealTimers();
});

describe('work under way, for the update check', () => {
  it('counts a write on its way, with nothing open', () => {
    expect(readReloadProbe().working).toBe(false);
    const end = beginWrite();
    expect(readReloadProbe().working).toBe(true);
    end();
    expect(readReloadProbe().working).toBe(false);
  });

  it('counts data being moved between accounts as unfinished, and tells the watch', async () => {
    const changed = vi.fn();
    const stop = watchReloadProbe(changed);
    expect(readReloadProbe().unfinished).toBe(false);
    const first = beginUnfinished('migration');
    expect(readReloadProbe()).toMatchObject({ unfinished: true, working: false });
    expect(safeToReload(readReloadProbe())).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
    let during = false;
    await asUnfinished('migration', async () => {
      first();
      first();
      during = readReloadProbe().unfinished;
    });
    expect(during).toBe(true);
    expect(readReloadProbe().unfinished).toBe(false);
    await expect(asUnfinished('migration', async () => Promise.reject(new Error('stopped')))).rejects.toThrow('stopped');
    expect(readReloadProbe().unfinished).toBe(false);
    expect(changed.mock.calls.length).toBeGreaterThanOrEqual(4);
    stop();
  });

  it('tells the watch when a write starts and when it ends', () => {
    const changed = vi.fn();
    const stop = watchReloadProbe(changed);
    const end = beginWrite();
    expect(changed).toHaveBeenCalledTimes(1);
    end();
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    beginWrite()();
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('is waited for until it ends, and no longer than the time given', async () => {
    await expect(whenWorkDone(1000)).resolves.toBeUndefined();

    const end = beginWrite();
    let done = false;
    void whenWorkDone(30_000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(done).toBe(false);
    end();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);

    // A write that hangs: the wait ends all the same.
    beginWrite();
    let given = false;
    void whenWorkDone(30_000).then(() => (given = true));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(given).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(given).toBe(true);
  });

  it('waits for a sync as for a write', async () => {
    const id = 'account-1';
    useData.setState((s) => ({ syncing: { ...s.syncing, [id]: true } }));
    let done = false;
    void whenWorkDone(30_000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    useData.setState((s) => ({ syncing: { ...s.syncing, [id]: false } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });
});
