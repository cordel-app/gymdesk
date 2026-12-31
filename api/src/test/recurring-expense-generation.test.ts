// #4886 — the daily job that creates the expenses of the recurring expenses due
// (`POST /recurring-expense-generation/run`). It runs over every gym, so the counters are only
// compared where nothing else can be due. The three flags are seeded off: this file switches them
// on and puts back what it found.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayInZone } from '../domain/homeDashboard';
import { RECURRING_EXPENSE_CATCH_UP_DAYS, addDays } from '../domain/recurringExpenses';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { cleanupTestGyms, createTestGym, request } from './helpers';

const FLAGS = ['finance.expenses', 'finance.expenses.expenses', 'finance.expenses.expenses.recurring'];
const SECRET = 'recurring-expense-secret';
const originalSecret = process.env.INTERNAL_JOBS_SECRET;
let originalFlags: { feature_key: string; enabled: number }[] = [];
let gymId: string;
let today: string;

async function setFlag(key: string, enabled: number) {
  await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled, key]);
  invalidateFeatureFlagsCache();
}

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  originalFlags = (await db.query<{ feature_key: string; enabled: number }>(
    'SELECT feature_key, enabled FROM feature_flags WHERE feature_key IN (?, ?, ?)', FLAGS)).rows;
  for (const key of FLAGS) await setFlag(key, 1);
  gymId = await createTestGym('Generation Gym');
  await db.query("UPDATE gyms SET time_zone = 'Europe/Madrid' WHERE id = ?", [gymId]);
  today = todayInZone('Europe/Madrid');
});

afterAll(async () => {
  if (originalSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
  else process.env.INTERNAL_JOBS_SECRET = originalSecret;
  for (const f of originalFlags) await setFlag(f.feature_key, f.enabled);
  await cleanupTestGyms();
  await db.end();
});

const run = () => request.post('/recurring-expense-generation/run').set('X-Internal-Secret', SECRET);
async function runOk() {
  const res = await run();
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

interface Template { start: string; next?: string; frequency?: string; status?: string; end?: string | null; terms?: number | null; gym?: string }

/** A template of 121.00 with one line, paid by direct debit. */
async function insertTemplate({ start, next = start, frequency = 'monthly', status = 'active', end = null, terms = 30, gym = gymId }: Template) {
  const { insertId: supplier } = await db.query("INSERT INTO suppliers (gym_id, supplier_type, name) VALUES (?, 'company', 'Landlord')", [gym]);
  const { insertId: category } = await db.query('INSERT INTO expense_categories (gym_id, name) VALUES (?, UUID())', [gym]);
  const { insertId: id } = await db.query(
    `INSERT INTO recurring_expenses (gym_id, name, supplier_id, status, frequency, start_date, next_occurrence_date, end_date, payment_method, payment_terms_days)
     VALUES (?, 'Rent', ?, ?, ?, ?, ?, ?, 'direct_debit', ?)`, [gym, supplier, status, frequency, start, next, end, terms]);
  await db.query(
    `INSERT INTO recurring_expense_lines
       (gym_id, recurring_expense_id, category_id, description, unit_price, base_amount, tax_rate, tax_amount, deductible_tax_rate, deductible_tax_amount)
     VALUES (?, ?, ?, 'Premises', 100, 100, 21, 21, 50, 10.5)`, [gym, id, category]);
  return { id, supplier, category };
}

const expensesOf = async (id: number) => (await db.query<any>(
  `SELECT id, name, supplier_id, status, payment_method, payment_terms_days, created_by,
          DATE_FORMAT(occurrence_date, '%Y-%m-%d') AS occurrence_date, DATE_FORMAT(issue_date, '%Y-%m-%d') AS issue_date,
          DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date
     FROM expenses WHERE recurring_expense_id = ? ORDER BY occurrence_date, id`, [id])).rows;
const datesOf = async (id: number) => (await expensesOf(id)).map((e) => e.occurrence_date);
const nextOf = async (id: number) => (await db.query<{ d: string }>(
  "SELECT DATE_FORMAT(next_occurrence_date, '%Y-%m-%d') AS d FROM recurring_expenses WHERE id = ?", [id])).rows[0].d;

it('refuses a call without the secret', async () => {
  const { id } = await insertTemplate({ start: today });
  expect((await request.post('/recurring-expense-generation/run')).status).toBe(401);
  expect((await request.post('/recurring-expense-generation/run').set('X-Internal-Secret', 'no')).status).toBe(401);
  expect(await expensesOf(id)).toEqual([]);
});

describe('on the day of an occurrence', () => {
  it('creates one draft with a copy of the template, due after its payment terms, and signs it as the system', async () => {
    const { id, supplier, category } = await insertTemplate({ start: today });
    await runOk();
    const [expense, ...others] = await expensesOf(id);
    expect(others).toEqual([]);
    expect(expense).toMatchObject({
      name: 'Rent', supplier_id: supplier, status: 'draft', payment_method: 'direct_debit', payment_terms_days: 30,
      occurrence_date: today, issue_date: today, due_date: addDays(today, 30), created_by: 'System',
    });
    const { rows: lines } = await db.query<any>(
      'SELECT category_id, description, base_amount, tax_amount, deductible_tax_amount FROM expense_lines WHERE expense_id = ?', [expense.id]);
    expect(lines).toEqual([{ category_id: category, description: 'Premises', base_amount: '100.00', tax_amount: '21.00', deductible_tax_amount: '10.50' }]);
    const { rows: audit } = await db.query<any>(
      `SELECT action, source, actor_user_id FROM audit_logs
        WHERE gym_id = ? AND ((entity_type = 'expense' AND entity_id = ?) OR (entity_type = 'recurring_expense' AND entity_id = ?)) ORDER BY id`,
      [gymId, String(expense.id), String(id)]);
    expect(audit).toEqual([{ action: 'generate', source: 'system', actor_user_id: null }, { action: 'create', source: 'system', actor_user_id: null }]);
  });

  it('creates nothing more when it runs again, or twice at once', async () => {
    const { id } = await insertTemplate({ start: today });
    await Promise.all([runOk(), runOk()]);
    await runOk();
    expect(await datesOf(id)).toEqual([today]);
  });

  it('does not repeat an occurrence whose expense already exists', async () => {
    const { id } = await insertTemplate({ start: today });
    await runOk();
    await db.query('UPDATE recurring_expenses SET next_occurrence_date = ? WHERE id = ?', [today, id]);
    await runOk();
    expect(await datesOf(id)).toEqual([today]);
    expect(await nextOf(id) > today).toBe(true);
  });

  it('goes by the date of the gym, not by the date in UTC', async () => {
    const [west, east] = ['Pacific/Pago_Pago', 'Pacific/Kiritimati']; // 25 hours apart: never on the same date
    const dates: Record<string, { id: number; own: string }[]> = {};
    for (const zone of [west, east]) {
      const gym = await createTestGym(`Generation ${zone}`);
      await db.query('UPDATE gyms SET time_zone = ? WHERE id = ?', [zone, gym]);
      const own = todayInZone(zone);
      dates[zone] = [
        { id: (await insertTemplate({ start: own, gym })).id, own },
        { id: (await insertTemplate({ start: addDays(own, 1), gym })).id, own },
      ];
    }
    await runOk();
    for (const zone of [west, east]) {
      expect(await datesOf(dates[zone][0].id), zone).toEqual([dates[zone][0].own]);
      expect(await datesOf(dates[zone][1].id), zone).toEqual([]);
    }
  });
});

describe('what it leaves alone', () => {
  it('generates nothing before its day, while inactive, after its end, once deleted or in a deleted gym', async () => {
    const deletedGym = await createTestGym('Generation Deleted Gym');
    const future = await insertTemplate({ start: addDays(today, 1) });
    const inactive = await insertTemplate({ start: today, status: 'inactive' });
    const ended = await insertTemplate({ start: addDays(today, -7), next: today, frequency: 'weekly', end: addDays(today, -1) });
    const deleted = await insertTemplate({ start: today });
    const orphan = await insertTemplate({ start: today, gym: deletedGym });
    await db.query('UPDATE recurring_expenses SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [deleted.id]);
    await db.query('UPDATE gyms SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [deletedGym]);
    await runOk();
    for (const t of [future, inactive, ended, deleted, orphan]) expect(await expensesOf(t.id)).toEqual([]);
  });

  it('generates nothing while the section is off', async () => {
    const { id } = await insertTemplate({ start: today });
    await setFlag(FLAGS[2], 0);
    try { await runOk(); } finally { await setFlag(FLAGS[2], 1); }
    expect(await expensesOf(id)).toEqual([]);
    expect(await nextOf(id)).toBe(today);
  });
});

describe('occurrences it missed', () => {
  it('creates one expense for each of the last days, and none for older ones', async () => {
    expect(RECURRING_EXPENSE_CATCH_UP_DAYS).toBe(7);
    const { id } = await insertTemplate({ start: addDays(today, -70), frequency: 'weekly', terms: null });
    const body = await runOk();
    expect(await datesOf(id)).toEqual([addDays(today, -7), today]);
    expect((await expensesOf(id)).map((e) => e.due_date)).toEqual([null, null]);
    expect(await nextOf(id)).toBe(addDays(today, 7));
    expect(body.metrics).toMatchObject({ created: body.created, skipped: body.skipped, failed: body.failed, updated: 0, deleted: 0 });
    // Its run is in the history Cordel → Jobs reads.
    const { rows } = await db.query<any>("SELECT status FROM job_run_log WHERE job = 'recurring_expense_generation' ORDER BY id DESC LIMIT 1");
    expect(rows[0].status).toBe('completed');
  });

  it('moves past the old ones without creating anything when none is recent', async () => {
    const { id } = await insertTemplate({ start: addDays(today, -355), frequency: 'yearly' });
    await runOk();
    expect(await expensesOf(id)).toEqual([]);
    expect(await nextOf(id) > today).toBe(true);
  });
});
