// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs } from '@/lib/ical/events';
import { useData, type Calendar } from '@/store/data';

// The first start of a run also compiles the modules, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const { setReminders } = vi.hoisted(() => ({ setReminders: vi.fn(async (_: { sets: Record<string, { title: string }[]> }) => ({ scheduled: 0 })) }));
vi.mock('@/lib/platform', async (original) => ({ ...(await original<object>()), isNative: true }));
vi.mock('./nativeReminders', () => ({
  NativeReminders: { setReminders, setSyncConfig: vi.fn(async () => {}), listStanding: vi.fn(async () => ({ keys: [] })), clearStanding: vi.fn(async () => {}), getStatus: vi.fn(async () => ({ permission: 'granted' })) },
}));

afterEach(() => useData.setState({ calendars: [], objects: {}, unsent: {} }));

describe('the reminders of an event that waits to be sent', () => {
  it('are in a set of their own, which the background worker does not replace', async () => {
    const { rescheduleReminders } = await import('./reminders');
    const { useSettings } = await import('@/store/settings');
    const id = 'acc|work';
    const start = new Date(Date.now() + 3 * 3600_000);
    const raw = (uid: string) => ({
      url: uid,
      etag: '',
      calendarId: id,
      data: createEventIcs({ uid, title: uid, description: '', location: '', start, end: start, allDay: false, timezone: 'UTC', alarms: [10], busy: true, attendees: [], categories: [] }),
    });
    const calendar: Calendar = { id, accountId: 'acc', remoteId: 'work', name: 'Work', color: '#2d772a', components: ['VEVENT'], readOnly: false, visible: true, order: 0 };
    useSettings.getState().update({ notificationsEnabled: true });
    useData.setState({ hydrated: true, calendars: [calendar], objects: { [id]: { sent: raw('sent'), waits: raw('waits') } }, unsent: { waits: { url: 'waits', calendarId: id, data: '' } } });
    rescheduleReminders();
    await vi.waitFor(() => expect(setReminders).toHaveBeenCalled(), 20_000);
    const { sets } = setReminders.mock.calls.at(-1)![0];
    expect(sets[id].map((r) => r.title)).toEqual(['sent']);
    expect(sets.unsent.map((r) => r.title)).toEqual(['waits']);
  });
});
