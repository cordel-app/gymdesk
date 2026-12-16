// #977 — a calendar event's execution status. Pure functions, no DB and no
// HTTP, so this is a unit test (CLAUDE.md). Since #4498 `domain/eventExecutionStatus.ts`
// reports the stored status, and every admin-facing read reports it through that module.

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  EVENT_EXECUTION_STATUSES,
  eventExecutionStatus,
  withEventExecutionStatus,
} from '../domain/eventExecutionStatus';
import { PERMISSION_MATRIX } from '../infra/permissions';

describe('eventExecutionStatus reports the stored status (#4498)', () => {
  it('passes the four execution values through unchanged', () => {
    for (const status of ['scheduled', 'not_used', 'completed', 'cancelled']) {
      expect(eventExecutionStatus({ status })).toBe(status);
    }
  });

  it('answers null for a status outside the execution axis', () => {
    // A `draft` manual event was never put on the calendar, so it neither ran
    // nor went unused — and no fifth execution value is invented for it.
    expect(eventExecutionStatus({ status: 'draft' })).toBeNull();
    expect(eventExecutionStatus({ status: null })).toBeNull();
    expect(eventExecutionStatus({ status: 'something_else' })).toBeNull();
  });

  it('derives nothing from the clock or the booking count', () => {
    // An ended, empty `scheduled` row stays `scheduled` until the cleanup job stores its verdict.
    const ended = { status: 'scheduled', ends_at: '2000-01-01T00:00:00Z', booked_count: 0 };
    expect(eventExecutionStatus(ended)).toBe('scheduled');
  });

  it('declares exactly the four statuses the ticket names', () => {
    expect([...EVENT_EXECUTION_STATUSES]).toEqual(['scheduled', 'not_used', 'completed', 'cancelled']);
    // `Completed`, not `Held` (#977 §1).
    expect(EVENT_EXECUTION_STATUSES).not.toContain('held' as never);
  });
});

describe('withEventExecutionStatus', () => {
  it('adds the field to every row and changes nothing else', () => {
    const rows = [
      { id: 1, status: 'not_used' },
      { id: 2, status: 'scheduled' },
      { id: 3, status: 'draft' },
    ];
    const shaped = withEventExecutionStatus(rows);
    expect(shaped.map((r) => r.execution_status)).toEqual(['not_used', 'scheduled', null]);
    expect(shaped.map((r) => r.id)).toEqual([1, 2, 3]);
    // The input is not mutated — the audit rows the router writes keep the
    // row as the database returned it.
    expect(rows[0]).not.toHaveProperty('execution_status');
  });

  it('is empty-safe', () => {
    expect(withEventExecutionStatus([])).toEqual([]);
  });
});

describe('every read reports it (#977)', () => {
  const API_SRC = join(__dirname, '..');
  const router = readFileSync(join(API_SRC, 'api', 'calendar-events.ts'), 'utf-8');

  it('reports it on every read of either router', () => {
    // A read that returned rows straight from the driver would be the one
    // surface that cannot say whether a slot went unused.
    expect(router).toContain("from '../domain/eventExecutionStatus'");
    const rawReads = router.match(/res\.(?:status\(201\)\.)?json\((?:rows\[0\]|rows|row)\)/g) ?? [];
    expect(rawReads, `reads returning raw rows: ${rawReads.join(', ')}`).toHaveLength(0);
  });
});

describe('Not used is an Admin concept and stays one (#977 §15)', () => {
  const API_SRC = join(__dirname, '..');
  const MEMBER_SRC = join(API_SRC, '..', '..', 'apps', 'member', 'src');

  it('keeps the two routers that report it out of a member\'s reach', () => {
    // `/class-sessions` and `/calendar-events` are both mounted behind
    // `requireModuleAccess('CALENDAR')`, and a member has none of it — which
    // is what makes "members should not see that an unused slot existed" a
    // property of the permission matrix rather than of each read.
    expect(PERMISSION_MATRIX.CALENDAR.member).toBe('NONE');
  });

  it('never answers not_used from the member-facing lifecycle', () => {
    // `computeCalendarEventStatus()` (#503 stage 5) is the member's own
    // vocabulary — scheduled / running / completed / cancelled. A fifth value
    // added there would put an operational state on a member's calendar, which
    // is the half of this rule #976 §2/§6/§7 already settled.
    const me = readFileSync(join(API_SRC, 'api', 'me.ts'), 'utf-8');
    expect(me).not.toContain('not_used');
    expect(me).not.toContain('execution_status');
  });

  it('is named nowhere in the Members app', () => {
    // CI runs `npm test` in api/ only, so the member app is scanned from here
    // (the same arrangement as the migration-074 gate).
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        const text = readFileSync(full, 'utf-8');
        if (text.includes('not_used') || text.includes('execution_status')) offenders.push(full);
      }
    };
    walk(MEMBER_SRC);
    expect(offenders, `the Members app names an Admin execution status: ${offenders.join(', ')}`).toEqual([]);
  });
});
