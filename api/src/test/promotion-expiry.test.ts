// #900: the scheduled sweep that expires Promotions past their End Date —
// `POST /promotion-lifecycle/run` (api/src/api/promotion-lifecycle.ts).
//
// The sweep is system-wide (one UPDATE across every gym, like the nightly
// runs), so this file normalises the world once in `beforeAll` — a Promotion
// another test file left behind with a past end date would otherwise show up in
// the counters asserted below. After that first sweep the only expirable rows
// in the database are the ones each test creates.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';
import { JOB_GYM_SCOPE_HEADER, JOB_RUN_MODE_HEADER } from '../domain/jobDiagnostics';

const SECRET = 'test-promotion-lifecycle-secret';

let gymId: string;
let otherGymId: string;

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  gymId = await createTestGym('Promotion Expiry Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Promotion Expiry Gym B');
  await sweep();
});

afterAll(async () => {
  delete process.env.INTERNAL_JOBS_SECRET;
  await cleanupTestGyms();
  await db.end();
});

const sweep = () => request.post('/promotion-lifecycle/run').set('X-Internal-Secret', SECRET);

/** `days` from today, as the `YYYY-MM-DD` string the promotion editor submits. */
function dayOffset(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function createPromo(opts: {
  gym?: string;
  name: string;
  status: string;
  endsAt: string;
  startsAt?: string;
}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, free_months, paid_months)
     VALUES (?, ?, ?, ?, ?, 1, 2)`,
    [opts.gym ?? gymId, opts.name, opts.startsAt ?? dayOffset(-30), opts.endsAt, opts.status],
  );
  return insertId;
}

async function statusOf(id: number): Promise<string> {
  const { rows } = await db.query<{ lifecycle_status: string }>(
    'SELECT lifecycle_status FROM promotions WHERE id = ?',
    [id],
  );
  return rows[0].lifecycle_status;
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

describe('POST /promotion-lifecycle/run auth', () => {
  it('401 without the internal secret', async () => {
    const res = await request.post('/promotion-lifecycle/run');
    expect(res.status).toBe(401);
  });

  it('401 with the wrong internal secret', async () => {
    const res = await request.post('/promotion-lifecycle/run').set('X-Internal-Secret', 'nope');
    expect(res.status).toBe(401);
  });

  it('a Clerk session is not what authenticates it', async () => {
    const res = await request.post('/promotion-lifecycle/run')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});

// ─── The expiration rules (§3, §5, §6, §13) ───────────────────────────────────

describe('which Promotions the sweep expires', () => {
  it("an active Promotion whose end date has passed becomes 'expired'", async () => {
    const id = await createPromo({ name: 'Past Active', status: 'active', endsAt: dayOffset(-1) });

    const res = await sweep();

    expect(res.status).toBe(200);
    expect(res.body.expired).toBe(1);
    expect(await statusOf(id)).toBe('expired');
  });

  it('an active Promotion whose end date has not passed stays active', async () => {
    const id = await createPromo({ name: 'Future Active', status: 'active', endsAt: dayOffset(1) });

    const res = await sweep();

    expect(res.body.expired).toBe(0);
    expect(await statusOf(id)).toBe('active');
  });

  it('a manually inactive Promotion is never expired, however old (§5)', async () => {
    // `promotions_dates_check` (migration 019) is `ends_at >= starts_at`, so a
    // Promotion this old needs a start date older still — the helper's default
    // is 30 days back.
    const id = await createPromo({
      name: 'Past Inactive', status: 'inactive', startsAt: dayOffset(-120), endsAt: dayOffset(-90),
    });

    await sweep();

    expect(await statusOf(id)).toBe('inactive');
  });

  it('a soft-deleted Promotion is left in the Recycle Bin', async () => {
    const id = await createPromo({ name: 'Past Deleted', status: 'deleted', endsAt: dayOffset(-2) });

    await sweep();

    expect(await statusOf(id)).toBe('deleted');
  });

  it('is idempotent — a second run changes nothing (§2)', async () => {
    const id = await createPromo({ name: 'Twice Swept', status: 'active', endsAt: dayOffset(-3) });

    const first = await sweep();
    const second = await sweep();

    expect(first.body.expired).toBe(1);
    expect(second.body.expired).toBe(0);
    expect(await statusOf(id)).toBe('expired');
  });

  it('expires across gyms in one run — it is a system-wide job', async () => {
    const mine = await createPromo({ name: 'Mine', status: 'active', endsAt: dayOffset(-1) });
    const theirs = await createPromo({ gym: otherGymId, name: 'Theirs', status: 'active', endsAt: dayOffset(-1) });

    const res = await sweep();

    expect(res.body.expired).toBe(2);
    expect(await statusOf(mine)).toBe('expired');
    expect(await statusOf(theirs)).toBe('expired');
  });
});

// ─── Only the status is written (§8) ──────────────────────────────────────────

describe('what the sweep does not touch', () => {
  it('leaves every other column and the benefit rows alone', async () => {
    const id = await createPromo({
      name: 'Rich Promo', status: 'active', startsAt: dayOffset(-60), endsAt: dayOffset(-5),
    });
    await db.query(
      `INSERT INTO promotion_membership_fee_benefits
         (gym_id, promotion_id, duration_months, enabled, action, value)
       VALUES (?, ?, 2, 1, 'fixed_price', 500.00)`,
      [gymId, id],
    );

    const { rows: before } = await db.query(
      `SELECT name, description, starts_at, ends_at, stackable, only_applicable_for_new_members,
              free_months, paid_months, bonus_months, pay_beforehand_months
         FROM promotions WHERE id = ?`,
      [id],
    );

    await sweep();

    const { rows: after } = await db.query(
      `SELECT name, description, starts_at, ends_at, stackable, only_applicable_for_new_members,
              free_months, paid_months, bonus_months, pay_beforehand_months
         FROM promotions WHERE id = ?`,
      [id],
    );
    expect(after[0]).toEqual(before[0]);
    expect(await statusOf(id)).toBe('expired');

    const { rows: mf } = await db.query<{ action: string; value: string }>(
      'SELECT action, value FROM promotion_membership_fee_benefits WHERE promotion_id = ?',
      [id],
    );
    expect(mf).toHaveLength(1);
    expect(mf[0].action).toBe('fixed_price');
  });
});

// ─── The status on the API surface (§7, §10) ──────────────────────────────────

describe('expired on the Promotions API', () => {
  it('GET /promotions?lifecycle_status=expired returns the expired ones only', async () => {
    const expiredId = await createPromo({ name: 'Filterable Expired', status: 'active', endsAt: dayOffset(-1) });
    const activeId = await createPromo({ name: 'Filterable Active', status: 'active', endsAt: dayOffset(10) });
    await sweep();

    const res = await request.get('/promotions?lifecycle_status=expired')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);

    expect(res.status).toBe(200);
    const ids = res.body.map((p: any) => p.id);
    expect(ids).toContain(expiredId);
    expect(ids).not.toContain(activeId);
  });

  it('an expired Promotion is still listed unfiltered, with its status', async () => {
    const id = await createPromo({ name: 'Listed Expired', status: 'active', endsAt: dayOffset(-1) });
    await sweep();

    const res = await request.get('/promotions')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);

    const row = res.body.find((p: any) => p.id === id);
    expect(row?.lifecycle_status).toBe('expired');
  });

  it('PUT /promotions/:id accepts the status the row already holds', async () => {
    const id = await createPromo({ name: 'Edited Expired', status: 'active', endsAt: dayOffset(-1) });
    await sweep();

    const res = await request.put(`/promotions/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Edited Expired renamed', lifecycle_status: 'expired' });

    expect(res.status).toBe(200);
    expect(await statusOf(id)).toBe('expired');
  });

  it('an expired Promotion cannot be applied to an assignment (§7)', async () => {
    const id = await createPromo({ name: 'Unappliable', status: 'active', endsAt: dayOffset(-1) });
    await sweep();

    const { rows } = await db.query<{ lifecycle_status: string }>(
      `SELECT lifecycle_status FROM promotions
        WHERE id = ? AND gym_id = ? AND lifecycle_status = 'active'`,
      [id, gymId],
    );
    // Every apply path (validatePromotionSelection / applyPromotionToMembership)
    // requires `lifecycle_status = 'active'`, so an expired Promotion is refused
    // there for exactly the same reason an inactive one is.
    expect(rows).toHaveLength(0);
  });

  it('a Promotion the sweep has not reached yet stays selectable', async () => {
    const id = await createPromo({ name: 'Still Live', status: 'active', endsAt: dayOffset(5) });
    await sweep();
    expect(await statusOf(id)).toBe('active');
  });
});

// ─── Saving dates re-decides the status (#3751) ───────────────────────────────
//
// The sweep only ever moves Active → Expired. A save that moves the End Date
// re-decides the date-driven status from the dates it leaves on the row, so the
// list shows the right status at once instead of an Expired Promotion that runs
// for another month.

describe('saving a Promotion re-decides its date-driven status (#3751)', () => {
  const put = (id: number, body: Record<string, unknown>) =>
    request.put(`/promotions/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send(body);

  it('an Expired Promotion whose End Date moves into the future is Active again', async () => {
    const id = await createPromo({ name: 'Extended', status: 'active', endsAt: dayOffset(-1) });
    await sweep();
    expect(await statusOf(id)).toBe('expired');

    // The editor carries the status it was opened with back unchanged.
    const res = await put(id, { ends_at: dayOffset(20), lifecycle_status: 'expired' });

    expect(res.status).toBe(200);
    expect(res.body.lifecycle_status).toBe('active');
    expect(await statusOf(id)).toBe('active');

    const list = await request.get('/promotions')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(list.body.find((p: any) => p.id === id)?.lifecycle_status).toBe('active');
  });

  it('an Active Promotion whose End Date moves into the past is Expired at once', async () => {
    const id = await createPromo({ name: 'Shortened', status: 'active', endsAt: dayOffset(20) });

    const res = await put(id, { ends_at: dayOffset(-2), lifecycle_status: 'active' });

    expect(res.status).toBe(200);
    expect(res.body.lifecycle_status).toBe('expired');
  });

  it('a Promotion that starts in the future is Active (the model has no upcoming status)', async () => {
    const id = await createPromo({ name: 'Upcoming', status: 'active', endsAt: dayOffset(-1) });
    await sweep();

    const res = await put(id, { starts_at: dayOffset(5), ends_at: dayOffset(40) });

    expect(res.status).toBe(200);
    expect(res.body.lifecycle_status).toBe('active');
  });

  it('an Inactive Promotion stays Inactive whatever its dates', async () => {
    const id = await createPromo({ name: 'Switched Off', status: 'inactive', endsAt: dayOffset(-1) });

    const future = await put(id, { ends_at: dayOffset(30) });
    expect(future.body.lifecycle_status).toBe('inactive');

    const past = await put(id, { ends_at: dayOffset(-3) });
    expect(past.body.lifecycle_status).toBe('inactive');
  });

  it('a save that does not touch the dates keeps an Expired Promotion Expired', async () => {
    const id = await createPromo({ name: 'Renamed Only', status: 'active', endsAt: dayOffset(-1) });
    await sweep();

    const res = await put(id, { name: 'Renamed Only 2' });

    expect(res.body.lifecycle_status).toBe('expired');
  });

  it('POST decides the status from the dates it is created with', async () => {
    const create = (body: Record<string, unknown>) =>
      request.post('/promotions')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ starts_at: dayOffset(-30), free_months: 1, ...body });

    const past = await create({ name: 'Created Past', ends_at: dayOffset(-1) });
    expect(past.status).toBe(201);
    expect(past.body.lifecycle_status).toBe('expired');

    const future = await create({ name: 'Created Future', ends_at: dayOffset(10), lifecycle_status: 'expired' });
    expect(future.body.lifecycle_status).toBe('active');

    const inactive = await create({ name: 'Created Inactive', ends_at: dayOffset(-1), lifecycle_status: 'inactive' });
    expect(inactive.body.lifecycle_status).toBe('inactive');
  });

  it('does not touch another gym\'s Promotion', async () => {
    const id = await createPromo({ gym: otherGymId, name: 'Other Gym', status: 'active', endsAt: dayOffset(-1) });
    await sweep();

    const res = await put(id, { ends_at: dayOffset(20) });

    expect(res.status).toBe(404);
    expect(await statusOf(id)).toBe('expired');
  });
});

// ─── #4526: reactivation, and the standard metrics ────────────────────────────
//
// The job's unit is one Promotion: every `active` or `expired` one is evaluated
// and lands in exactly one counter — `updated` when it is expired or
// reactivated, `skipped` when it is left alone. `inactive` and `deleted` ones
// are outside the job and are neither touched nor counted.

describe('reactivating an expired Promotion whose End Date moved past today (#4526)', () => {
  it("an expired Promotion whose End Date is later than today becomes 'active'", async () => {
    const id = await createPromo({ name: 'Extended By Hand', status: 'expired', endsAt: dayOffset(10) });

    const res = await sweep();

    expect(res.status).toBe(200);
    expect(res.body.reactivated).toBe(1);
    expect(res.body.expired).toBe(0);
    expect(await statusOf(id)).toBe('active');
  });

  it('an expired Promotion whose End Date is today or in the past stays expired', async () => {
    const today = await createPromo({ name: 'Ends Today', status: 'expired', endsAt: dayOffset(0) });
    const past = await createPromo({ name: 'Ended', status: 'expired', endsAt: dayOffset(-4) });

    const res = await sweep();

    expect(res.body.reactivated).toBe(0);
    expect(await statusOf(today)).toBe('expired');
    expect(await statusOf(past)).toBe('expired');
  });

  it('an inactive or deleted Promotion with a future End Date is left alone', async () => {
    const inactive = await createPromo({ name: 'Off, Future', status: 'inactive', endsAt: dayOffset(10) });
    const deleted = await createPromo({ name: 'Binned, Future', status: 'deleted', endsAt: dayOffset(10) });

    const res = await sweep();

    expect(res.body.reactivated).toBe(0);
    expect(await statusOf(inactive)).toBe('inactive');
    expect(await statusOf(deleted)).toBe('deleted');
  });

  it('is idempotent — a reactivated Promotion is not updated again by the next run', async () => {
    const id = await createPromo({ name: 'Reactivated Once', status: 'expired', endsAt: dayOffset(7) });

    const first = await sweep();
    const second = await sweep();

    expect(first.body.reactivated).toBe(1);
    expect(second.body.reactivated).toBe(0);
    expect(second.body.expired).toBe(0);
    expect(await statusOf(id)).toBe('active');
  });
});

describe('the standard metrics of a run (#4526)', () => {
  async function latestScheduledMetrics() {
    const { rows } = await db.query<{ details: unknown }>(
      `SELECT details FROM job_run_log
        WHERE job = 'promotion_lifecycle' AND run_mode IS NULL AND status = 'completed'
        ORDER BY id DESC LIMIT 1`,
    );
    const details = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    return (details as { metrics: Record<string, number> }).metrics;
  }

  async function inScopeCount(): Promise<number> {
    const { rows } = await db.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM promotions WHERE lifecycle_status IN ('active', 'expired')`,
    );
    return Number(rows[0].n);
  }

  it('processed counts the in-scope Promotions, one outcome each, and the counters reconcile', async () => {
    await createPromo({ name: 'M Expire', status: 'active', endsAt: dayOffset(-1) });
    await createPromo({ name: 'M Reactivate', status: 'expired', endsAt: dayOffset(5) });
    await createPromo({ name: 'M Keep Active', status: 'active', endsAt: dayOffset(5) });
    await createPromo({ name: 'M Keep Expired', status: 'expired', endsAt: dayOffset(-5) });
    await createPromo({ name: 'M Inactive', status: 'inactive', endsAt: dayOffset(5) });
    const expected = await inScopeCount();

    const res = await sweep();
    const m = await latestScheduledMetrics();

    expect(res.body).toEqual({ expired: 1, reactivated: 1 });
    expect(m.processed).toBe(expected);
    expect(m.updated).toBe(2);
    expect(m.skipped).toBe(expected - 2);
    expect(m.created + m.failed + m.deleted).toBe(0);
    expect(m.created + m.updated + m.skipped + m.failed + m.deleted).toBe(m.processed);

    // The next run changes nothing: every Promotion is skipped.
    await sweep();
    const again = await latestScheduledMetrics();
    expect(again).toEqual({ processed: expected, created: 0, updated: 0, skipped: expected, failed: 0, deleted: 0 });
  });

  it('a gym-scoped Debug run evaluates, moves and counts only that gym\'s Promotions', async () => {
    const scopedGym = await createTestGym('Promotion Lifecycle Scoped Gym');
    const expire = await createPromo({ gym: scopedGym, name: 'S Expire', status: 'active', endsAt: dayOffset(-1) });
    const reactivate = await createPromo({ gym: scopedGym, name: 'S Reactivate', status: 'expired', endsAt: dayOffset(3) });
    await createPromo({ gym: scopedGym, name: 'S Keep', status: 'expired', endsAt: dayOffset(0) });
    await createPromo({ gym: scopedGym, name: 'S Inactive', status: 'inactive', endsAt: dayOffset(3) });
    const outside = await createPromo({ gym: otherGymId, name: 'Outside', status: 'expired', endsAt: dayOffset(3) });

    const res = await request.post('/promotion-lifecycle/run')
      .set('X-Internal-Secret', SECRET)
      .set(JOB_RUN_MODE_HEADER, 'debug')
      .set(JOB_GYM_SCOPE_HEADER, scopedGym);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ expired: 1, reactivated: 1, mode: 'debug' });
    expect(await statusOf(expire)).toBe('expired');
    expect(await statusOf(reactivate)).toBe('active');
    expect(await statusOf(outside)).toBe('expired');

    const { rows } = await db.query<{ id: number; details: unknown }>(
      `SELECT id, details FROM job_run_log
        WHERE job = 'promotion_lifecycle' AND run_mode = 'debug' ORDER BY id DESC LIMIT 1`,
    );
    const details = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    expect((details as any).metrics).toEqual({ processed: 3, created: 0, updated: 2, skipped: 1, failed: 0, deleted: 0 });

    const { rows: report } = await db.query<{ entity_id: string; process_status: string; internal_message: string }>(
      'SELECT entity_id, process_status, internal_message FROM job_run_report_rows WHERE job_run_log_id = ?',
      [rows[0].id],
    );
    expect(report).toHaveLength(3);
    const reactivatedRow = report.find((r) => Number(r.entity_id) === reactivate);
    expect(reactivatedRow?.process_status).toBe('processed');
    expect(reactivatedRow?.internal_message).toMatch(/^Reactivated/);

    // Leave the world settled for the scheduled-run counters of the other tests.
    await sweep();
  });
});
