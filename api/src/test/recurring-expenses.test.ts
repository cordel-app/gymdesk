// Tests for recurring-expenses.ts router
//
// #4833 stage 4 — Finance → Expenses → Recurring Expenses: templates, their schedule and the
// expenses generated from them. The three flags are seeded off, so this file switches them on and
// puts back what it found. Callers are plain users, since a superadmin bypasses flags and
// permissions. The dates of a schedule are covered by recurring-expenses.unit.test.ts.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { todayInZone } from '../domain/homeDashboard';
import { addDays } from '../domain/recurringExpenses';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import {
  TEST_AUTH_HEADER,
  TEST_USER_ID,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  eventually,
  request,
} from './helpers';

// Who the next requests come from. `as()` changes the user for one call.
const caller = vi.hoisted(() => ({ userId: 'test-user-id' }));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockImplementation(async () => ({ sub: caller.userId })),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: {},
          fullName: 'Test User',
          firstName: 'Test',
          lastName: 'User',
          emailAddresses: [],
          primaryEmailAddressId: null,
        }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

const FLAGS = ['finance.expenses', 'finance.expenses.expenses', 'finance.expenses.expenses.recurring'];
const READERS = ['accountant', 'front_desk'] as const;
const EXCLUDED = ['trainer_performance', 'nutritionist'] as const;

let originalFlags: { feature_key: string; enabled: number }[] = [];
let gymId: string;
let otherGymId: string; // TEST_USER_ID is its admin too

async function setFlag(key: string, enabled: number) {
  await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled, key]);
  invalidateFeatureFlagsCache();
}

beforeAll(async () => {
  const { rows } = await db.query<{ feature_key: string; enabled: number }>(
    'SELECT feature_key, enabled FROM feature_flags WHERE feature_key IN (?, ?, ?)', FLAGS);
  expect(rows).toHaveLength(FLAGS.length);
  originalFlags = rows;
  for (const key of FLAGS) await setFlag(key, 1);

  gymId = await createTestGym('Recurring Gym');
  otherGymId = await createTestGym('Recurring Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  for (const role of [...READERS, ...EXCLUDED]) await createTestMembership(gymId, role, `recurring-${role}`);
});

afterAll(async () => {
  for (const f of originalFlags) await setFlag(f.feature_key, f.enabled);
  await cleanupTestGyms();
  await db.end();
});

// ─── Request helpers ─────────────────────────────────────────────────────────

type Method = 'get' | 'post' | 'put' | 'delete';

function call(method: Method, path: string, body?: object, gym = gymId) {
  const r = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
  return body ? r.send(body) : r;
}

async function as(userId: string, method: Method, path: string, body?: object) {
  caller.userId = userId;
  try {
    return await call(method, path, body);
  } finally {
    caller.userId = TEST_USER_ID;
  }
}

/** The body of an answer that must have the given status. */
async function ok(status: number, method: Method, path: string, body?: object, gym = gymId) {
  const res = await call(method, path, body, gym);
  expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBe(status);
  return res.body;
}

async function refused(status: number, code: string | undefined, method: Method, path: string, body?: object) {
  const answer = await ok(status, method, path, body);
  if (code) expect(answer.code).toBe(code);
}

let sequence = 0;
const unique = (prefix: string) => `${prefix} ${++sequence}`;

/** 100.00 with no tax. */
const untaxed = (overrides: object = {}) => ({ description: 'Concept', unit_price: '100', tax_rate: '0', ...overrides });
/** Every month from 31 January. */
const template = (overrides: object = {}) => ({
  name: unique('Recurring'), frequency: 'monthly', interval_count: 1, start_date: '2026-01-31', lines: [untaxed()], ...overrides,
});

const create = (overrides: object = {}, gym = gymId) => ok(201, 'post', '/recurring-expenses', template(overrides), gym);
const read = (id: number, gym = gymId) => ok(200, 'get', `/recurring-expenses/${id}`, undefined, gym);
const readExpense = (id: number, gym = gymId) => ok(200, 'get', `/expenses/${id}`, undefined, gym);
/** Resolves to the generated expense. */
async function generate(id: number, occurrence_date: string, gym = gymId) {
  const { expense_id } = await ok(201, 'post', `/recurring-expenses/${id}/generate`, { occurrence_date }, gym);
  return readExpense(expense_id, gym);
}
async function pay(expenseId: number, amount: string, payment_date: string, gym = gymId) {
  await ok(201, 'post', `/expenses/${expenseId}/payments`, { payment_date, amount, payment_method: 'cash' }, gym);
}
/** Only the API moves it, so a test that needs another one writes it. */
const setNext = (id: number, date: string) => db.query('UPDATE recurring_expenses SET next_occurrence_date = ? WHERE id = ?', [date, id]);
async function generatedRows(id: number) {
  return (await db.query<{ id: number; occurrence_date: string }>(
    `SELECT id, DATE_FORMAT(occurrence_date, '%Y-%m-%d') AS occurrence_date
       FROM expenses WHERE recurring_expense_id = ? ORDER BY id`, [id])).rows;
}

const createCategory = (gym = gymId) => ok(201, 'post', '/expense-categories', { name: unique('Category') }, gym);

async function insertSupplier(status = 'active', gym = gymId) {
  const name = unique('Supplier');
  const { insertId } = await db.query(
    "INSERT INTO suppliers (gym_id, supplier_type, name, status) VALUES (?, 'company', ?, ?)", [gym, name, status]);
  return { id: insertId, name };
}

// ─── Access ──────────────────────────────────────────────────────────────────

describe('access', () => {
  it('answers 401 without a token', async () => {
    expect((await request.get('/recurring-expenses').set('x-gym-id', gymId)).status).toBe(401);
  });

  it('answers 403 to a user with no membership in the gym', async () => {
    const stranger = await createTestGym('Recurring Stranger Gym');
    expect((await call('get', '/recurring-expenses', undefined, stranger)).status).toBe(403);
  });

  it.each(READERS)('%s reads but writes nothing', async (role) => {
    const user = `recurring-${role}`;
    const recurring = await create();
    const path = `/recurring-expenses/${recurring.id}`;
    expect((await as(user, 'get', '/recurring-expenses')).status).toBe(200);
    expect((await as(user, 'get', path)).status).toBe(200);

    const writes: [Method, string, object?][] = [
      ['post', '/recurring-expenses', template()],
      ['put', path, { name: 'Changed' }],
      ['post', `${path}/generate`, { occurrence_date: '2026-01-31' }],
      ['delete', path],
    ];
    for (const [method, url, body] of writes) {
      expect((await as(user, method, url, body)).status, `${method} ${url}`).toBe(403);
    }
    expect(await read(recurring.id)).toEqual(recurring);
  });

  it.each(EXCLUDED)('%s cannot read them', async (role) => {
    expect((await as(`recurring-${role}`, 'get', '/recurring-expenses')).status).toBe(403);
  });

  it.each(FLAGS)('answers 403 to an admin while %s is off', async (key) => {
    await setFlag(key, 0);
    try {
      expect((await call('get', '/recurring-expenses')).status).toBe(403);
    } finally {
      await setFlag(key, 1);
    }
  });

  it("another gym's template is neither read, written, generated nor listed", async () => {
    const foreign = await create({}, otherGymId);
    const path = `/recurring-expenses/${foreign.id}`;
    const attempts: [Method, string, object?][] = [
      ['get', path],
      ['put', path, { name: 'Taken' }],
      ['post', `${path}/generate`, { occurrence_date: '2026-01-31' }],
      ['delete', path],
    ];
    for (const [method, url, body] of attempts) await ok(404, method, url, body);

    const { items } = await ok(200, 'get', '/recurring-expenses?limit=200');
    expect(items.map((r: any) => r.id)).not.toContain(foreign.id);
    expect(await read(foreign.id, otherGymId)).toEqual(foreign);
    expect(await generatedRows(foreign.id)).toEqual([]);
  });
});

// ─── Creating ────────────────────────────────────────────────────────────────

describe('creating a recurring expense', () => {
  it('keeps its data, adds up its lines and creates no expense', async () => {
    const category = await createCategory();
    const supplier = await insertSupplier();
    const before = await ok(200, 'get', '/expenses');

    const recurring = await create({
      number: 'REC-1', supplier_id: supplier.id, interval_count: 2, end_date: '2026-12-31', payment_method: 'direct_debit', payment_terms_days: 30,
      lines: [
        // 3 x 33.3333 = 99.9999, less 10 % = 89.99991 -> 90.00; 21 % = 18.90; half deductible = 9.45
        {
          description: 'Phone', category_id: category.id, quantity: '3', unit_price: '33.3333', discount_percent: '10',
          tax_rate: '21', deductible_tax_rate: '50',
        },
        untaxed({ description: 'Insurance', unit_price: '50' }),
      ],
    });

    expect(recurring).toMatchObject({
      number: 'REC-1', supplier_id: supplier.id, supplier_name: supplier.name, status: 'active',
      frequency: 'monthly', interval_count: 2, start_date: '2026-01-31', next_occurrence_date: '2026-01-31',
      end_date: '2026-12-31', payment_method: 'direct_debit', payment_terms_days: 30, categories: [category.name],
      base_amount: '140.00', tax_amount: '18.90', deductible_tax_amount: '9.45', total_amount: '158.90',
      total_paid: '0.00', payments: [], documents: [], created_by: 'Test User', modified_at: null,
    });
    expect(recurring.lines).toMatchObject([
      { description: 'Phone', category_id: category.id, base_amount: '90.00', tax_amount: '18.90', deductible_tax_amount: '9.45' },
      { description: 'Insurance', category_id: null, base_amount: '50.00', tax_amount: '0.00', deductible_tax_amount: '0.00' },
    ]);
    expect(await read(recurring.id)).toEqual(recurring);
    expect(await ok(200, 'get', '/expenses')).toEqual(before);
  });

  it('needs neither a number, a supplier, an end nor payment terms', async () => {
    expect(await create()).toMatchObject({ number: null, supplier_id: null, end_date: null, payment_method: null, payment_terms_days: null });
  });

  it.each<[string, object, string?]>([
    ['no name', { name: '' }],
    ['no lines', { lines: [] }],
    ['tax with no deductible share', { lines: [untaxed({ tax_rate: '21' })] }],
    ['too many decimals in the unit price', { lines: [untaxed({ unit_price: '1.00001' })] }],
    ['no start date', { start_date: undefined }],
    ['an unknown frequency', { frequency: 'daily' }],
    ['an interval of 0', { interval_count: 0 }],
    ['an interval of 100', { interval_count: 100 }],
    ['an unknown status', { status: 'paused' }],
    ['negative payment terms', { payment_terms_days: -1 }],
    ['an end before the start', { end_date: '2026-01-30' }],
    ['an unknown payment method', { payment_method: 'cheque' }],
  ])('refuses one with %s', async (_case, overrides, code) => {
    await refused(400, code, 'post', '/recurring-expenses', template(overrides));
  });
});

// ─── Editing and deleting ────────────────────────────────────────────────────

describe('editing a recurring expense', () => {
  it('moves the next occurrence to the first date of the new schedule from the current one on', async () => {
    const { id } = await create();
    await setNext(id, '2026-03-31');
    const path = `/recurring-expenses/${id}`;
    expect(await ok(200, 'put', path, { name: 'Renamed' })).toMatchObject({ name: 'Renamed', next_occurrence_date: '2026-03-31' });
    // Every Saturday from 31 January: 28 March is before the current next one, 4 April is not.
    expect((await ok(200, 'put', path, { frequency: 'weekly' })).next_occurrence_date).toBe('2026-04-04');
    expect((await ok(200, 'put', path, { start_date: '2026-06-01' })).next_occurrence_date).toBe('2026-06-01');
  });

  it('ignores a next occurrence sent to it, and refuses an end before the start, changing nothing', async () => {
    const recurring = await create({ next_occurrence_date: '2026-02-28' });
    expect(recurring.next_occurrence_date).toBe('2026-01-31');
    const path = `/recurring-expenses/${recurring.id}`;
    expect((await ok(200, 'put', path, { next_occurrence_date: '2026-03-31' })).next_occurrence_date).toBe('2026-01-31');
    const before = await read(recurring.id);
    await refused(400, 'recurring_expense_end_before_start', 'put', path, { name: 'No', end_date: '2026-01-30' });
    expect(await read(recurring.id)).toEqual(before);
  });

  it('never goes back to a date already generated, nor makes up past ones, when the schedule changes', async () => {
    const today = todayInZone('Europe/Madrid');
    // Every year, a month ago: the next one is eleven months away.
    const { id } = await create({ frequency: 'yearly', start_date: addDays(today, -30) });
    await generate(id, addDays(today, -30));
    const path = `/recurring-expenses/${id}`;
    const weekly = await ok(200, 'put', path, { frequency: 'weekly', start_date: addDays(today, -28) });
    expect(weekly.next_occurrence_date).toBe(today);
    await generate(id, today);
    expect((await ok(200, 'put', path, { interval_count: 2 })).next_occurrence_date).toBe(addDays(today, 14));
  });

  it('takes lines as the whole list, and refuses a line id of another template', async () => {
    const recurring = await create({ lines: [untaxed({ description: 'Keep' }), untaxed({ description: 'Drop' })] });
    const sibling = await create();
    const [keep, drop] = recurring.lines;
    const path = `/recurring-expenses/${recurring.id}`;
    await ok(400, 'put', path, { lines: [untaxed({ id: sibling.lines[0].id, description: 'Taken' })] });
    expect(await read(sibling.id)).toEqual(sibling);

    const edited = await ok(200, 'put', path, {
      lines: [untaxed({ description: 'New', unit_price: '5' }), untaxed({ id: keep.id, description: 'Kept', unit_price: '20' })],
    });
    expect(edited).toMatchObject({ total_amount: '25.00', modified_by: 'Test User' });
    expect(edited.lines).toMatchObject([{ description: 'New' }, { id: keep.id, description: 'Kept', base_amount: '20.00' }]);
    const { rows } = await db.query<any>('SELECT deleted_at, deleted_by FROM recurring_expense_lines WHERE id = ?', [drop.id]);
    expect(rows[0]).toMatchObject({ deleted_at: expect.anything(), deleted_by: 'Test User' });
  });
});

it('neither editing nor deleting a template changes the expenses generated from it; deletion is logical and signed', async () => {
  const first = await insertSupplier();
  const second = await insertSupplier();
  const { id, lines, name } = await create({ supplier_id: first.id, payment_terms_days: 10 });
  // The template's current name is shown beside the expense's own as the label of the link.
  const own = async (expenseId: number) => {
    const { recurring_expense_name: _label, ...expense } = await readExpense(expenseId);
    return expense;
  };
  const expense = await own((await generate(id, '2026-01-31')).id);

  await ok(200, 'put', `/recurring-expenses/${id}`, {
    name: 'Edited', supplier_id: second.id, payment_method: 'cash', payment_terms_days: 60, lines: [untaxed({ id: lines[0].id, description: 'Edited', unit_price: '7' })],
  });
  expect(expense.name).toBe(name);
  expect(await own(expense.id)).toEqual(expense);

  await ok(204, 'delete', `/recurring-expenses/${id}`);
  expect(await own(expense.id)).toEqual(expense);
  await ok(404, 'get', `/recurring-expenses/${id}`);
  await ok(404, 'post', `/recurring-expenses/${id}/generate`, { occurrence_date: '2026-02-28' });
  const { items } = await ok(200, 'get', '/recurring-expenses?limit=200');
  expect(items.map((r: any) => r.id)).not.toContain(id);
  const { rows } = await db.query<any>('SELECT deleted_at, deleted_by FROM recurring_expenses WHERE id = ?', [id]);
  expect(rows[0]).toMatchObject({ deleted_at: expect.anything(), deleted_by: 'Test User' });
});

// ─── Generating ──────────────────────────────────────────────────────────────

describe('generating the next expense', () => {
  it('creates one draft with the template’s data and moves the template to the following occurrence', async () => {
    const category = await createCategory();
    const supplier = await insertSupplier();
    const recurring = await create({
      number: 'REC-2', supplier_id: supplier.id, payment_method: 'card', payment_terms_days: 30,
      lines: [
        {
          description: 'Phone', category_id: category.id, quantity: '3', unit_price: '33.3333', discount_percent: '10',
          tax_rate: '21', deductible_tax_rate: '50',
        },
        untaxed({ description: 'Insurance', unit_price: '50' }),
      ],
    });
    const expense = await generate(recurring.id, '2026-01-31');

    expect(expense).toMatchObject({
      name: recurring.name, number: null, status: 'draft', payment_status: 'unpaid', recurring_expense_id: recurring.id,
      supplier_id: supplier.id, occurrence_date: '2026-01-31', issue_date: '2026-01-31', due_date: '2026-03-02', payment_method: 'card', payment_terms_days: 30, payment_date: null,
      base_amount: '140.00', tax_amount: '18.90', deductible_tax_amount: '9.45', total_amount: '158.90',
      created_by: 'Test User', payments: [],
    });
    const facts = (lines: any[]) => lines.map(({ id: _i, created_at: _c, ...l }) => l);
    expect(facts(expense.lines)).toEqual(facts(recurring.lines));
    expect(await generatedRows(recurring.id)).toEqual([{ id: expense.id, occurrence_date: '2026-01-31' }]);
    expect((await read(recurring.id)).next_occurrence_date).toBe('2026-02-28');
    const { items } = await ok(200, 'get', '/expenses?limit=200');
    expect(items.map((e: any) => e.id)).toContain(expense.id);
  });

  it('goes back to the 31st after a short month, and without payment terms there is no due date', async () => {
    const { id } = await create();
    for (const date of ['2026-01-31', '2026-02-28', '2026-03-31']) {
      expect(await generate(id, date)).toMatchObject({ issue_date: date, due_date: null });
    }
    expect((await read(id)).next_occurrence_date).toBe('2026-04-30');
  });

  it('is refused while inactive', async () => {
    const { id } = await create({ status: 'inactive' });
    await refused(409, 'recurring_expense_inactive', 'post', `/recurring-expenses/${id}/generate`, { occurrence_date: '2026-01-31' });
    await ok(200, 'put', `/recurring-expenses/${id}`, { status: 'active' });
    await generate(id, '2026-01-31');
  });

  it('is refused once the next occurrence is after the end date, which is itself included', async () => {
    const { id } = await create({ end_date: '2026-02-28' });
    await generate(id, '2026-01-31');
    await generate(id, '2026-02-28');
    await refused(409, 'recurring_expense_finished', 'post', `/recurring-expenses/${id}/generate`, { occurrence_date: '2026-03-31' });
    expect(await generatedRows(id)).toHaveLength(2);
  });

  it('is refused for an occurrence that is not the next one, such as the one just generated', async () => {
    const { id } = await create();
    await generate(id, '2026-01-31');
    for (const occurrence_date of ['2026-01-31', '2026-03-31']) {
      await refused(409, 'recurring_expense_moved', 'post', `/recurring-expenses/${id}/generate`, { occurrence_date });
    }
    await ok(400, 'post', `/recurring-expenses/${id}/generate`, {});
    expect(await generatedRows(id)).toHaveLength(1);
    expect((await read(id)).next_occurrence_date).toBe('2026-02-28');
  });

  it('two concurrent requests for one occurrence create exactly one expense', async () => {
    const { id } = await create();
    const results = await Promise.all([1, 2].map(() => call('post', `/recurring-expenses/${id}/generate`, { occurrence_date: '2026-01-31' })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe('recurring_expense_moved');
    expect(await generatedRows(id)).toHaveLength(1);
    expect((await read(id)).next_occurrence_date).toBe('2026-02-28');
  });

  it.each<[string, Method, string]>([['cancelled', 'post', '/cancel'], ['deleted', 'delete', '']])(
    'an occurrence that comes round again is refused while its expense is alive, and allowed once it is %s', async (_case, method, suffix) => {
      const { id } = await create();
      const expense = await generate(id, '2026-01-31');
      await setNext(id, '2026-01-31');
      await refused(409, 'recurring_expense_already_generated', 'post', `/recurring-expenses/${id}/generate`, { occurrence_date: '2026-01-31' });
      expect(await generatedRows(id)).toHaveLength(1);

      await ok(method === 'delete' ? 204 : 200, method, `/expenses/${expense.id}${suffix}`);
      const again = await generate(id, '2026-01-31');
      expect(again.id).not.toBe(expense.id);
      expect((await read(id)).next_occurrence_date).toBe('2026-02-28');
    });
});

// ─── Payments and documents of its expenses ──────────────────────────────────

it('shows the payments and documents of the expenses generated from it, and adds up those payments once', async () => {
  const { id } = await create({ lines: [untaxed(), untaxed(), untaxed()] });
  await create(); // another template, to be left out of
  const january = await generate(id, '2026-01-31');
  const february = await generate(id, '2026-02-28');
  expect(await read(id)).toMatchObject({ total_paid: '0.00', payments: [], documents: [] });

  for (const { id: expenseId } of [january, february]) await ok(200, 'post', `/expenses/${expenseId}/confirm`);
  await pay(january.id, '50', '2026-02-01');
  await pay(january.id, '25', '2026-02-02');
  await pay(february.id, '10', '2026-03-01');
  // An expense of no template, paid too.
  const plain = await ok(201, 'post', '/expenses', { name: unique('Expense'), issue_date: '2026-01-31', lines: [untaxed()] });
  await ok(200, 'post', `/expenses/${plain.id}/confirm`);
  await pay(plain.id, '99', '2026-02-01');
  for (const expenseId of [february.id, plain.id]) {
    await db.query(
      `INSERT INTO expense_documents (gym_id, expense_id, document_type, file_name, content_type, size_bytes, storage_key)
       VALUES (?, ?, 'invoice', 'invoice.pdf', 'application/pdf', 10, ?)`, [gymId, expenseId, `test/${gymId}/${expenseId}`]);
  }

  const recurring = await read(id);
  expect(recurring).toMatchObject({ total_amount: '300.00', total_paid: '85.00' });
  const facts = recurring.payments.map((p: any) => [p.expense_id, p.occurrence_date, p.payment_date, p.amount]);
  expect(facts).toHaveLength(3);
  expect(facts).toEqual(expect.arrayContaining([
    [january.id, '2026-01-31', '2026-02-01', '50.00'],
    [january.id, '2026-01-31', '2026-02-02', '25.00'],
    [february.id, '2026-02-28', '2026-03-01', '10.00'],
  ]));
  expect(recurring.documents).toHaveLength(1);
  expect(recurring.documents[0]).toMatchObject({ expense_id: february.id, occurrence_date: '2026-02-28', file_name: 'invoice.pdf' });

  const { items } = await ok(200, 'get', '/recurring-expenses?limit=200');
  expect(items.find((r: any) => r.id === id)).toMatchObject({ total_amount: '300.00', total_paid: '85.00' });
});

// ─── List ────────────────────────────────────────────────────────────────────

describe('GET /recurring-expenses', () => {
  let listGym: string;
  let categoryId: number;
  const list = (query = '') => ok(200, 'get', `/recurring-expenses?${query}`, undefined, listGym);
  const names = async (query = '') => (await list(query)).items.map((r: any) => r.name);

  beforeAll(async () => {
    listGym = await createTestGym('Recurring List Gym');
    await createTestMembership(listGym, 'admin');
    categoryId = (await createCategory(listGym)).id;
    await create({ name: 'Rent', number: 'INV-77', start_date: '2026-03-01' }, listGym);
    // Two lines in the category: it must still be listed once.
    await create({
      name: 'Power', start_date: '2026-01-01', lines: [untaxed({ category_id: categoryId }), untaxed({ category_id: categoryId })],
    }, listGym);
    await create({ name: 'Water', start_date: '2026-02-01', status: 'inactive' }, listGym);
  });

  it('is ordered by name', async () => {
    expect(await names()).toEqual(['Power', 'Rent', 'Water']);
  });

  it.each([
    ['q=inv-7', ['Rent']],
    ['q=ate', ['Water']],
    ['status=active', ['Power', 'Rent']],
    ['status=inactive', ['Water']],
  ])('filters by %s', async (query, expected) => {
    expect(await names(query)).toEqual(expected);
  });

  it('filters by category', async () => {
    expect(await list(`category_id=${categoryId}`)).toMatchObject({ total: 1, items: [{ name: 'Power', total_amount: '200.00' }] });
  });

  it('pages, and total counts every match rather than the page', async () => {
    const first = await list('limit=2');
    const second = await list('limit=2&offset=2');
    expect([first.total, second.total]).toEqual([3, 3]);
    expect([...first.items, ...second.items].map((r: any) => r.name)).toEqual(['Power', 'Rent', 'Water']);
    expect(first.items).toHaveLength(2);
  });
});

// ─── Categories and suppliers ────────────────────────────────────────────────

describe('categories of its lines', () => {
  it("another gym's or an inactive one is refused; the line that has one keeps it when it becomes inactive", async () => {
    const foreign = await createCategory(otherGymId);
    const category = await createCategory();
    const { id, lines: [holder] } = await create({ lines: [untaxed({ category_id: category.id })] });
    const path = `/recurring-expenses/${id}`;
    await ok(200, 'put', `/expense-categories/${category.id}`, { status: 'inactive' });

    for (const category_id of [foreign.id, category.id]) {
      await ok(400, 'post', '/recurring-expenses', template({ lines: [untaxed({ category_id })] }));
      await ok(400, 'put', path, { lines: [untaxed({ category_id })] });
    }
    const kept = await ok(200, 'put', path, { lines: [untaxed({ id: holder.id, category_id: category.id, description: 'Edited' })] });
    expect(kept.lines).toMatchObject([{ id: holder.id, category_id: category.id, description: 'Edited' }]);
    expect((await generate(id, '2026-01-31')).lines[0].category_id).toBe(category.id);
  });

  it('one used by a live template cannot be deleted; once the template is deleted, it can', async () => {
    const category = await createCategory();
    const { id } = await create({ lines: [untaxed({ category_id: category.id })] });
    await refused(409, 'expense_category_in_use', 'delete', `/expense-categories/${category.id}`);
    await ok(204, 'delete', `/recurring-expenses/${id}`);
    await ok(204, 'delete', `/expense-categories/${category.id}`);
  });
});

describe('its supplier', () => {
  it("another gym's, a deleted or an inactive one is refused", async () => {
    const own = await create();
    const deleted = await insertSupplier();
    await db.query('UPDATE suppliers SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [deleted.id]);
    for (const { id: supplier_id } of [await insertSupplier('active', otherGymId), deleted, await insertSupplier('inactive')]) {
      await ok(400, 'post', '/recurring-expenses', template({ supplier_id }));
      await ok(400, 'put', `/recurring-expenses/${own.id}`, { supplier_id });
    }
    expect(await read(own.id)).toEqual(own);
  });

  it('the one it has is kept when it becomes inactive, and can be removed', async () => {
    const supplier = await insertSupplier();
    const { id } = await create({ supplier_id: supplier.id });
    await db.query("UPDATE suppliers SET status = 'inactive' WHERE id = ?", [supplier.id]);
    const path = `/recurring-expenses/${id}`;
    expect(await ok(200, 'put', path, { name: 'Edited', supplier_id: supplier.id })).toMatchObject({ name: 'Edited', supplier_id: supplier.id });
    expect((await generate(id, '2026-01-31')).supplier_id).toBe(supplier.id);
    expect((await ok(200, 'put', path, { supplier_id: null })).supplier_id).toBeNull();
  });
});

// ─── Audit ───────────────────────────────────────────────────────────────────

it('every write is recorded in the audit log, the generated expense’s creation included', async () => {
  const { id } = await create();
  await ok(200, 'put', `/recurring-expenses/${id}`, { name: 'Audited' });
  const expense = await generate(id, '2026-01-31');
  await ok(204, 'delete', `/recurring-expenses/${id}`);
  const actions = (type: string, entityId: number, count: number) => eventually(
    async () => (await db.query<{ action: string }>(
      'SELECT action FROM audit_logs WHERE gym_id = ? AND entity_type = ? AND entity_id = ?', [gymId, type, String(entityId)],
    )).rows.map((r) => r.action).sort(),
    (found) => found.length >= count,
  );
  expect(await actions('recurring_expense', id, 4)).toEqual(['create', 'delete', 'generate', 'update']);
  expect(await actions('expense', expense.id, 1)).toEqual(['create']);
});
