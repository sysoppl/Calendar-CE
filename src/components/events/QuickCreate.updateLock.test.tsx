// @vitest-environment jsdom
// The update lock (src/components/update/AppUpdateLock.tsx) lies over the
// page: a press on it, "Go back and save first" among others, must not count
// as a press outside Quick Create, which would close what was typed in it.
import { act, createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LOCAL_ACCOUNT_ID, useData } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { QuickCreate } from './QuickCreate';

const PERSONAL = `${LOCAL_ACCOUNT_ID}|personal`;
let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
  useSettings.setState({ ...DEFAULT_SETTINGS, language: 'en', defaultCalendarId: PERSONAL });
  useData.setState({
    accounts: [{ id: LOCAL_ACCOUNT_ID, kind: 'local', name: 'On this device', useProxy: false }],
    calendars: [{ id: PERSONAL, accountId: LOCAL_ACCOUNT_ID, remoteId: 'personal', name: 'Personal', color: '#2d772a', components: ['VEVENT'], readOnly: false, visible: true, order: 0 }],
  });
  useUi.setState({ eventEditor: null, quickCreate: null, toasts: [] });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  useUi.setState({ eventEditor: null, quickCreate: null });
  document.body.innerHTML = '';
});

describe('Quick Create under the update lock', () => {
  it('stays open under a press on the lock, and closes under one elsewhere', () => {
    useUi.setState({ quickCreate: { id: 1, start: new Date(2026, 9, 14, 9), end: new Date(2026, 9, 14, 10), allDay: false, title: 'Dentist' } });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    flushSync(() => root!.render(h(QuickCreate)));
    const lock = document.createElement('div');
    lock.setAttribute('role', 'alertdialog');
    lock.setAttribute('data-app-update-lock', 'web');
    const back = lock.appendChild(document.createElement('button'));
    document.body.appendChild(lock);
    act(() => void back.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(useUi.getState().quickCreate).not.toBeNull();
    lock.remove();
    act(() => void document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(useUi.getState().quickCreate).toBeNull();
  });
});
