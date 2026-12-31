// The API's own clock for the system jobs (`api/job-timer.ts`), against the real routes.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../infra/db';
import { jobTimerTick } from '../api/job-timer';
import { reminderNotificationRow, type ReminderCandidate } from '../domain/bookingReminders';
import { recordNotifications } from '../infra/notifications';
import { cleanupTestGyms, createTestGym, request } from './helpers';

const SECRET = 'test-job-timer-secret';
const JOBS = ['booking_reminders', 'payment_transaction_reconcile', 'service_reservation_conversion'];
const previousSecret = process.env.INTERNAL_JOBS_SECRET;

let gymId: string;
let memberId: number;

const counts = async (): Promise<Record<string, number>> => {
  const { rows } = await db.query<{ job: string; n: number }>(
    'SELECT job, COUNT(*) AS n FROM job_run_log WHERE run_mode IS NULL GROUP BY job ORDER BY job');
  return Object.fromEntries(rows.map((r) => [r.job, Number(r.n)]));
};
/** The 15-minute jobs alone: the daily ones depend on the time of day the suite runs at. */
const runs = async () => Object.fromEntries(Object.entries(await counts()).filter(([job]) => JOBS.includes(job)));
const eachJob = (n: number) => Object.fromEntries(JOBS.map((j) => [j, n]));
const ageRuns = (minutes: number) =>
  db.query('UPDATE job_run_log SET started_at = DATE_SUB(started_at, INTERVAL ? MINUTE)', [minutes]);
const reminders = async () => {
  const { rows } = await db.query(
    "SELECT id FROM member_notifications WHERE member_id = ? AND type = 'booking_reminder_2h'", [memberId]);
  return rows.length;
};
async function bookSessionIn(minutes: number): Promise<void> {
  const { insertId: eventId } = await db.query(
    `INSERT INTO calendar_events (gym_id, title, starts_at, ends_at, status)
     VALUES (?, 'Spin Class', DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE), 'scheduled')`,
    [gymId, minutes, minutes + 60]);
  await db.query(
    "INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status) VALUES (?, ?, ?, 'booked')",
    [gymId, eventId, memberId]);
}

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  gymId = await createTestGym();
});

beforeEach(async () => {
  await db.query('DELETE FROM job_run_log');
  const { insertId } = await db.query(
    "INSERT INTO members (gym_id, name, email) VALUES (?, 'Timer Member', ?)",
    [gymId, `timer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.com`]);
  memberId = insertId;
});

afterAll(async () => {
  if (previousSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
  else process.env.INTERNAL_JOBS_SECRET = previousSecret;
  await db.query('DELETE FROM job_run_log');
  await db.query('DELETE FROM recurring_booking_run_log');
  await cleanupTestGyms();
  await db.end();
});

describe('job timer', () => {
  it('starts the three 15-minute jobs', async () => {
    await bookSessionIn(90);
    await jobTimerTick(app);
    expect(await runs()).toEqual(eachJob(1));
    expect(await reminders()).toBe(1);
  });

  it('waits 15 minutes between runs, whoever started the last one', async () => {
    await request.post('/booking-reminders/run').set('X-Internal-Secret', SECRET).expect(200);
    await jobTimerTick(app);
    await jobTimerTick(app);
    expect(await runs()).toEqual(eachJob(1));

    await ageRuns(10);
    await jobTimerTick(app);
    expect(await runs()).toEqual(eachJob(1));

    await ageRuns(5);
    await jobTimerTick(app);
    expect(await runs()).toEqual(eachJob(2));
  });

  it('catches up on its first tick after the API was down', async () => {
    await jobTimerTick(app);
    await ageRuns(300);
    await bookSessionIn(20);
    await jobTimerTick(app);
    expect(await runs()).toEqual(eachJob(2));
    expect(await reminders()).toBe(1);
  });

  it('does not take a Sandbox run for a real one', async () => {
    await db.query("INSERT INTO job_run_log (job, status, run_mode, started_at) VALUES ('booking_reminders', 'completed', 'sandbox', UTC_TIMESTAMP())");
    await jobTimerTick(app);
    expect(await runs()).toEqual(eachJob(1));
  });

  it('leaves a job to the API process that is already on it', async () => {
    await db.withNamedLock('job-timer:booking_reminders', 0, () => jobTimerTick(app));
    expect(await runs()).toEqual({ payment_transaction_reconcile: 1, service_reservation_conversion: 1 });
    // The lock is free again afterwards.
    await jobTimerTick(app);
    expect(await runs()).toEqual(eachJob(1));
  });

  it('starts nothing without the internal secret', async () => {
    delete process.env.INTERNAL_JOBS_SECRET;
    try { await jobTimerTick(app); } finally { process.env.INTERNAL_JOBS_SECRET = SECRET; }
    expect(await runs()).toEqual({});
  });
});

describe('job timer, daily and weekly jobs', () => {
  const countOf = async (table: string) => Number((await db.query(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n);
  /** Ticks until the later times of today that are already due have run too. */
  const settle = async () => { for (let i = 0; i < 3; i += 1) await jobTimerTick(app); };

  beforeEach(async () => { await db.query('DELETE FROM recurring_booking_run_log'); });

  it('starts every one whose time has come, each time once, and never the billing run', async () => {
    const billingRuns = await countOf('billing_run_log');
    await settle();
    const first = await counts();
    for (const job of ['billing_cleanup', 'promotion_lifecycle', 'assignment_lifecycle', 'plan_allowance_renewals',
      'billing_window_maintenance', 'alerts_retention_cleanup', 'calendar_event_cleanup', 'personal_data_retention', 'recurring_expense_generation']) {
      expect(first[job], job).toBeGreaterThanOrEqual(1);
    }
    expect(await countOf('recurring_booking_run_log')).toBe(1);
    expect(first.verifactu_submission).toBeUndefined(); // paused
    expect(await countOf('billing_run_log')).toBe(billingRuns);

    await settle();
    expect(await counts()).toEqual(first);
    expect(await countOf('recurring_booking_run_log')).toBe(1);
  });

  it('counts the run GitHub started, so it does not start it again', async () => {
    await request.post('/calendar-event-cleanup/run').set('X-Internal-Secret', SECRET).expect(200);
    await settle();
    expect((await counts()).calendar_event_cleanup).toBe(1);
  });
});

describe('overlapping reminder passes', () => {
  it('wait for each other, so the second one sees what the first one sent', async () => {
    await bookSessionIn(60);
    const pass = () => request.post('/booking-reminders/run').set('X-Internal-Secret', SECRET).then((r) => r);
    let second!: ReturnType<typeof pass>;
    // Another pass, in the middle of its work: it has chosen this booking and not written yet.
    await db.withNamedLock('booking-reminders', 0, async () => {
      second = pass();
      await new Promise((r) => setTimeout(r, 500));
      const { rows } = await db.query('SELECT calendar_event_id FROM calendar_event_bookings WHERE member_id = ?', [memberId]);
      await recordNotifications(gymId, [reminderNotificationRow({ member_id: memberId, calendar_event_id: rows[0].calendar_event_id, title: 'Spin Class' } as ReminderCandidate)]);
    });
    expect((await second).status).toBe(200);
    expect(await reminders()).toBe(1);
  });
});
