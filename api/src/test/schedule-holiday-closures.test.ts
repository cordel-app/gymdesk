// #4228: generated Calendar Events respect the gym's holidays, full-day
// closures and special opening hours, matched on the gym's own calendar date.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import { materializeScheduleRule } from '../domain/scheduleEngine';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';

// Auckland is ahead of UTC by 12–13 hours, so a morning class there falls on
// the previous UTC date: matching a holiday on the UTC date would miss it.
const ZONE = 'Pacific/Auckland';

let gymId: string;
let activityTypeId: number;

/** A Mon–Thu week two weeks ahead (gym-local dates), safely in the future. */
function futureWeek() {
  const mon = DateTime.now().setZone(ZONE).startOf('week').plus({ weeks: 2 });
  const d = (n: number) => mon.plus({ days: n }).toISODate()!;
  return { mon: d(0), tue: d(1), wed: d(2), thu: d(3) };
}

async function addHoliday(h: {
  date_start: string; date_end?: string; is_closed: boolean;
  start_time?: string | null; end_time?: string | null; annual_renewal?: boolean;
}) {
  await db.query(
    `INSERT INTO gym_holiday_hours (gym_id, date_start, date_end, start_time, end_time, is_closed, annual_renewal)
     VALUES (?,?,?,?,?,?,?)`,
    [gymId, h.date_start, h.date_end ?? h.date_start, h.start_time ?? null, h.end_time ?? null,
      h.is_closed ? 1 : 0, h.annual_renewal ? 1 : 0],
  );
}

async function localSlots(ruleId: number): Promise<string[]> {
  const { rows } = await db.query(
    `SELECT starts_at, ends_at FROM calendar_events
     WHERE schedule_rule_id = ? AND deleted_at IS NULL ORDER BY starts_at`,
    [ruleId],
  );
  return rows.map((r: any) => {
    const s = DateTime.fromJSDate(r.starts_at, { zone: 'utc' }).setZone(ZONE);
    const e = DateTime.fromJSDate(r.ends_at, { zone: 'utc' }).setZone(ZONE);
    return `${s.toISODate()} ${s.toFormat('HH:mm')}-${e.toFormat('HH:mm')}`;
  });
}

beforeAll(async () => {
  gymId = await createTestGym('Holiday Materialization Gym');
  await createTestMembership(gymId, 'admin');
  await db.query('UPDATE gyms SET timezone = ?, time_zone = ? WHERE id = ?', [ZONE, ZONE, gymId]);

  const res = await request
    .post('/activity-types')
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send({ name: 'Holiday PT', duration_minutes: 60, max_capacity: 1, status: 'active' });
  expect(res.status).toBe(201);
  activityTypeId = res.body.id;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('schedule materialization and gym holidays (#4228)', () => {
  it('skips closures and occurrences outside special hours, keeps normal dates', async () => {
    const w = futureWeek();
    // Tuesday: full-day closure.
    await addHoliday({ date_start: w.tue, is_closed: true });
    // Wednesday: special hours 10:00–11:30 — only the 10:00–11:00 slot fits.
    await addHoliday({ date_start: w.wed, is_closed: false, start_time: '10:00', end_time: '11:30' });
    // Thursday: an annual closure configured three years ago on the same day.
    const thuThreeYearsAgo = DateTime.fromISO(w.thu).minus({ years: 3 }).toISODate()!;
    await addHoliday({ date_start: thuThreeYearsAgo, is_closed: true, annual_renewal: true });

    const res = await request
      .post(`/activity-types/${activityTypeId}/schedule-rules`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({
        type: 'weekly', start_date: w.mon, end_date: w.thu,
        weekdays: [1, 2, 3, 4], start_time: '09:00', end_time: '12:00',
      });
    expect(res.status).toBe(201);
    const ruleId = res.body.id;

    expect(await localSlots(ruleId)).toEqual([
      `${w.mon} 09:00-10:00`,
      `${w.mon} 10:00-11:00`,
      `${w.mon} 11:00-12:00`,
      `${w.wed} 10:00-11:00`,
    ]);

    const skipped = res.body.skipped_occurrences as Array<{ date: string; start_time: string; reason: string }>;
    expect(skipped).toHaveLength(8);
    expect(skipped.filter((s) => s.date === w.tue).every((s) => s.reason === 'closed')).toBe(true);
    expect(skipped.filter((s) => s.date === w.thu).every((s) => s.reason === 'closed')).toBe(true);
    expect(skipped.filter((s) => s.date === w.wed).map((s) => [s.start_time, s.reason])).toEqual([
      ['09:00', 'outside_special_hours'],
      ['11:00', 'outside_special_hours'],
    ]);

    // Re-running materialization creates no duplicate, and a closure added
    // afterwards does not touch the events already generated.
    await addHoliday({ date_start: w.mon, is_closed: true });
    const rerun = await materializeScheduleRule(ruleId, ZONE);
    expect(await localSlots(ruleId)).toHaveLength(4);
    expect(rerun.skipped.filter((s) => s.date === w.mon)).toHaveLength(3);
  });

  it('applies the rules to one-off and monthly rules', async () => {
    const w = futureWeek();
    const nextWeekFri = DateTime.fromISO(w.mon).plus({ days: 11 }).toISODate()!;
    await addHoliday({ date_start: nextWeekFri, is_closed: true });

    const oneOff = await request
      .post(`/activity-types/${activityTypeId}/schedule-rules`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ type: 'one_off', start_date: nextWeekFri, start_time: '18:00', end_time: '19:00' });
    expect(oneOff.status).toBe(201);
    expect(await localSlots(oneOff.body.id)).toEqual([]);
    expect(oneOff.body.skipped_occurrences).toEqual([
      { date: nextWeekFri, start_time: '18:00', end_time: '19:00', reason: 'closed' },
    ]);

    // Monthly: the last Saturday of a month three months ahead, under special
    // hours that do not contain the 19:00 class.
    const month = DateTime.now().setZone(ZONE).plus({ months: 3 });
    const lastSat = month.endOf('month').startOf('day');
    const sat = lastSat.minus({ days: (lastSat.weekday - 6 + 7) % 7 }).toISODate()!;
    await addHoliday({ date_start: sat, is_closed: false, start_time: '09:00', end_time: '14:00' });

    const monthly = await request
      .post(`/activity-types/${activityTypeId}/schedule-rules`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({
        type: 'monthly', start_date: month.startOf('month').toISODate(), end_date: month.endOf('month').toISODate(),
        weekday: 6, ordinal: 'last', start_time: '19:00', end_time: '20:00',
      });
    expect(monthly.status).toBe(201);
    expect(await localSlots(monthly.body.id)).toEqual([]);
    expect(monthly.body.skipped_occurrences).toEqual([
      { date: sat, start_time: '19:00', end_time: '20:00', reason: 'outside_special_hours' },
    ]);
  });
});
