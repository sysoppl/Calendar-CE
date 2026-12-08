// Work the person started that a reload would cut off, and that nothing
// takes up again by itself as it was: moving data between accounts
// ("Move my data", src/lib/migrate.ts).
//
// The update check never locks the app over such work, however long it
// waits, and its lock's button does not load the page while it runs
// (src/lib/appUpdate/controller.ts `unfinished`): the notice says that the
// new version follows, and it does the moment the work is over.
import { create } from 'zustand';

export type UnfinishedKind = 'migration';

export const useUnfinishedWork = create<{ count: Record<UnfinishedKind, number> }>(() => ({ count: { migration: 0 } }));

function add(kind: UnfinishedKind, by: number): void {
  useUnfinishedWork.setState((s) => ({ count: { ...s.count, [kind]: Math.max(0, s.count[kind] + by) } }));
}

/** Notes that `kind` of work started; the function returned notes that it ended (once, however often it is called). */
export function beginUnfinished(kind: UnfinishedKind): () => void {
  add(kind, 1);
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    add(kind, -1);
  };
}

/** Runs `work` noted as unfinished work of `kind` until it settles. */
export async function asUnfinished<T>(kind: UnfinishedKind, work: () => Promise<T>): Promise<T> {
  const end = beginUnfinished(kind);
  try {
    return await work();
  } finally {
    end();
  }
}

/** Whether any such work runs now. */
export function unfinishedWork(): boolean {
  return Object.values(useUnfinishedWork.getState().count).some((n) => n > 0);
}
