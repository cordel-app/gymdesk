// #4874 — Home's Platform Status: what it shows with and without an answer, and the heartbeat's life.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { platformRows } from '@/lib/platformStatus';
import { PRESENCE_HEARTBEAT_MS, newConnectionId, startPresence } from '@/lib/presence';

describe('platformRows', () => {
  it('always lists both platforms, unknown rather than zero without an answer', () => {
    expect(platformRows(null)).toEqual([
      { key: 'admin_app', status: 'unknown', activeUsers: null },
      { key: 'members_app', status: 'unknown', activeUsers: null },
    ]);
  });
  it('keeps a real zero and a count the API could not read apart', () => {
    const rows = platformRows({ platforms: { admin_app: { status: 'online', active_users: 0 }, members_app: { status: 'offline', active_users: null } } });
    expect(rows.map((r) => [r.status, r.activeUsers])).toEqual([['online', 0], ['offline', null]]);
  });
});

describe('startPresence', () => {
  let page: EventTarget & { hidden: boolean };
  beforeEach(() => {
    vi.useFakeTimers();
    page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', page);
    vi.stubGlobal('window', new EventTarget());
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('beats now and on every interval, a failed beat included, and leaves once stopped', async () => {
    const beat = vi.fn(async () => { throw new Error('offline'); });
    const leave = vi.fn();
    const stop = startPresence(beat, leave);
    expect(beat).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PRESENCE_HEARTBEAT_MS * 2);
    expect(beat).toHaveBeenCalledTimes(3);
    stop();
    expect(leave).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PRESENCE_HEARTBEAT_MS * 2);
    expect(beat).toHaveBeenCalledTimes(3);
  });

  it('leaves when the page goes away and beats again when it comes back', () => {
    const beat = vi.fn(async () => undefined);
    const leave = vi.fn();
    startPresence(beat, leave);
    window.dispatchEvent(new Event('pagehide'));
    expect(leave).toHaveBeenCalledTimes(1);
    page.dispatchEvent(new Event('visibilitychange'));
    expect(beat).toHaveBeenCalledTimes(2);
  });

  it('uses the id format the API accepts, new for each tab', () => {
    expect(newConnectionId()).toMatch(/^[0-9a-f]{32}$/);
    expect(newConnectionId()).not.toBe(newConnectionId());
  });
});
