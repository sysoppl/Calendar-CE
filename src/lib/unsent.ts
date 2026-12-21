// New items made while their server could not be reached (offline, or away
// from the server's network), kept here until they can be sent. This file
// keeps the list; store/data.ts puts items on it, shows them and sends them.
//
// The list has a key of its own in the objects store, apart from the copies
// of what the servers hold. Those are written whole by every tab and may be
// thrown away and downloaded again; this is the only copy there is. So each
// change of it is one transaction (two tabs cannot write over each other's),
// and it rejects when it was not stored. The items are as readable on the
// device as the calendars' copies next to them, and go with their account.
import { editList, loadList } from './storage';

export interface UnsentItem {
  /** Where the item goes on the server; it follows from the UID. */
  url: string;
  calendarId: string;
  data: string;
  /**
   * A request with it went out and no answer said that it was refused: the
   * server may have it. Set before each try, as the page may end during one.
   */
  sent?: true;
  /** Changed here since a copy may have reached the server: that copy is older. */
  edited?: true;
  /** Deleted here although the server may have it: what is left to do is to delete it there. */
  gone?: true;
}

/** Shares the objects store with the calendars; with no `|` in it, it is never taken for one. */
const KEY = 'unsent';

function usable(value: unknown): value is UnsentItem {
  const v = value as Partial<UnsentItem> | null;
  return !!v && typeof v === 'object' && [v.url, v.calendarId, v.data].every((f) => typeof f === 'string');
}

/** The items waiting, or `null` when they could not be read. */
export async function loadUnsent(): Promise<UnsentItem[] | null> {
  const list = await loadList(KEY);
  return list && list.filter(usable);
}

/**
 * Changes the list in one step; resolves to what is stored then. Rejects
 * when it could not be stored, and then nothing has changed.
 */
export function editUnsent(edit: (list: UnsentItem[]) => UnsentItem[]): Promise<UnsentItem[]> {
  return editList(KEY, (list) => edit(list.filter(usable)));
}

/** Whether an item belongs to a calendar of the account. */
export const ofAccount = (accountId: string) => (item: Pick<UnsentItem, 'calendarId'>) => item.calendarId.startsWith(`${accountId}|`);

/**
 * Runs `work` unless another tab is sending the account's items just now.
 * Without the Web Locks API (a page served over plain http has none) it
 * always runs: two tabs that send the same item both create it at one
 * address, which the server lets only one of them do.
 */
export async function whileSending(accountId: string, work: () => Promise<void>): Promise<void> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return work();
  // What `work` throws is passed on; a lock that cannot be had at all does not stop it.
  let started = false;
  try {
    await locks.request(`calendar.unsent:${accountId}`, { ifAvailable: true }, async (lock) => {
      started = true;
      if (lock) await work();
    });
  } catch (err) {
    if (started) throw err;
    await work();
  }
}
