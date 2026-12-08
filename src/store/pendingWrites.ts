// Writes on their way: a change of an item or of a calendar going to its
// backend (and, for a calendar on this device, into IndexedDB). What such a
// write shows before its answer is in memory only (`writeObject` in
// ./data.ts), and a move between calendars is two writes with the item in one
// place only between them: a page loaded again while one runs loses it
// without a word. The update check counts them as work under way
// (src/components/update/reloadProbe.ts), so that neither its own reload nor
// the lock's button loads the page while one runs (for a bounded time).
//
// Writes of other layers are counted the same way with `trackWrite` or
// `beginWrite`.
import { create } from 'zustand';

export const usePendingWrites = create<{ count: number }>(() => ({ count: 0 }));

/** Counts one write under way; the function returned ends it (once: a second call does nothing). */
export function beginWrite(): () => void {
  usePendingWrites.setState((s) => ({ count: s.count + 1 }));
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    usePendingWrites.setState((s) => ({ count: Math.max(0, s.count - 1) }));
  };
}

/** Runs `work`, counted as a write under way until it settles; resolves or rejects as `work` does. */
export async function trackWrite<T>(work: () => Promise<T>): Promise<T> {
  const end = beginWrite();
  try {
    return await work();
  } finally {
    end();
  }
}

/** `action` with every call of it counted by `trackWrite`. */
export function tracked<A extends unknown[], R>(action: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return (...args) => trackWrite(() => action(...args));
}

/** Whether a write is under way. */
export function writesUnderWay(): boolean {
  return usePendingWrites.getState().count > 0;
}
