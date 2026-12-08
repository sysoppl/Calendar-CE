// What is open on the page, for the update check's question whether the app
// may be locked and the page loaded again without a word
// (src/lib/appUpdate/reload.ts), and the signals that it may have changed.
import type { ReloadProbe } from '@/lib/appUpdate/reload';
import { isDialogOpen } from '@/components/ui/Modal';
import { useData } from '@/store/data';
import { usePendingWrites } from '@/store/pendingWrites';
import { useUi } from '@/store/ui';
import { unfinishedWork, useUnfinishedWork } from '@/store/unfinishedWork';

/** Text fields: what a person types into (not buttons, boxes or sliders). */
const TEXT_FIELDS = 'textarea, [contenteditable=""], [contenteditable="true"], input:not([type]), input[type="text"], input[type="email"], input[type="password"], input[type="search"], input[type="url"], input[type="tel"], input[type="number"]';

function isTextField(el: Element | null): boolean {
  return !!el && el instanceof HTMLElement && el.matches(TEXT_FIELDS) && !(el as HTMLInputElement).readOnly;
}

/**
 * Work under way that a reload would cut off without a word: a write on its
 * way (an item or a calendar changed, moved, deleted, imported; the event
 * card's delete, a drag and a toast's Undo too, which run with nothing open:
 * src/store/pendingWrites.ts), and a sync of any account (it writes what was
 * changed here to the CalDAV server). Moving calendars between accounts runs
 * in its own dialog, which counts as open anyway, and as unfinished work
 * (src/store/unfinishedWork.ts), which the lock never comes over.
 */
function workUnderWay(): boolean {
  return usePendingWrites.getState().count > 0 || Object.values(useData.getState().syncing).some(Boolean);
}

/** Calls `changed` whenever what `workUnderWay` reads may have changed; returns what stops it. */
function watchWork(changed: () => void): () => void {
  const stops = [usePendingWrites.subscribe((s, before) => s.count !== before.count && changed()), useData.subscribe((s, before) => s.syncing !== before.syncing && changed())];
  return () => {
    for (const stop of stops) stop();
  };
}

/**
 * Resolves once no work is under way (at once when none is), or after
 * `timeoutMs` all the same: a write that hangs does not hold the update for
 * good. Never rejects. The update check waits on it right before it loads
 * the page (`workDone` of `startAppUpdate`).
 */
export function whenWorkDone(timeoutMs: number): Promise<void> {
  if (!workUnderWay()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    const stop = watchWork(() => {
      if (!workUnderWay()) done();
    });
  });
}

/** The page as it is now. */
export function readReloadProbe(): ReloadProbe {
  const ui = useUi.getState();
  const overlayOpen = !!(
    ui.eventEditor ||
    ui.taskEditor ||
    ui.quickCreate ||
    ui.popover ||
    ui.settings ||
    ui.searchOpen ||
    ui.calendarDialog ||
    ui.accountDialog ||
    ui.subscriptionDialog ||
    ui.holidaysDialog ||
    ui.confirmPrompt ||
    ui.scopePrompt
  );
  const fields = typeof document === 'undefined' ? [] : [...document.querySelectorAll<HTMLElement>(TEXT_FIELDS)];
  const filled = fields.some((el) => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value !== '' : (el.textContent ?? '') !== ''));
  return {
    modalOpen: isDialogOpen(),
    overlayOpen,
    typing: typeof document !== 'undefined' && isTextField(document.activeElement),
    filled,
    working: workUnderWay(),
    unfinished: unfinishedWork(),
  };
}

/**
 * Calls `changed` whenever what `readReloadProbe` reads may have changed: the
 * interface's store (editors, Settings, prompts), the writes under way, the
 * data store (syncs), unfinished work (moving data), a dialog opened or closed
 * (each is a child of <body>, as the toasts are), the focus moving and text
 * typed or cleared. No polling. Returns what stops it.
 */
export function watchReloadProbe(changed: () => void): () => void {
  const stops = [useUi.subscribe(changed), useUnfinishedWork.subscribe(changed), watchWork(changed)];
  if (typeof document !== 'undefined') {
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => changed()) : null;
    observer?.observe(document.body, { childList: true });
    // After the event's own handlers ran (a field cleared by its form's reset, an editor closed by a click).
    const later = () => void setTimeout(changed, 0);
    const events = ['focusin', 'focusout', 'input', 'change', 'reset', 'submit'] as const;
    for (const name of events) document.addEventListener(name, later, true);
    stops.push(() => {
      observer?.disconnect();
      for (const name of events) document.removeEventListener(name, later, true);
    });
  }
  return () => {
    for (const stop of stops) stop();
  };
}
