// Tests for expenses.ts and expense-categories.ts routers
//
// #4833 stage 1 — Finance → Expenses: categories, expenses, their lines and payments.
// The section's flag and its parent are seeded off, so this file switches both on and puts back
// what it found. Callers are plain users, since a superadmin bypasses flags and permissions.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_EXPENSE_CATEGORIES } from '../domain/expenseCategories';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import {
  GYM_REGISTRATION_FIELDS,
  TEST_AUTH_HEADER,
  TEST_USER_ID,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  eventually,
  request,
} from './helpers';

// Who the next requests come from. `as()` changes the user for one call.
const caller = vi.hoisted(() => ({ userId: 'test-user-id', superadmin: false }));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockImplementation(async () => ({ sub: caller.userId })),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockImplementation(async () => ({
          publicMetadata: caller.superadmin ? { platform_role: 'superadmin' } : {},
          fullName: 'Test User',
          firstName: 'Test',
          lastName: 'User',
          emailAddresses: [],
          primaryEmailAddressId: null,
        })),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: {
        createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
        revokeInvitation: vi.fn().mockResolvedValue({}),
      },
      emailAddresses: {
        getEmailAddress: vi.fn().mockResolvedValue({ emailAddress: 'test@example.com' }),
      },
    })),
  };
});

const FLAGS = ['finance.expenses', 'finance.expenses.expenses'];
const READERS = ['accountant', 'front_desk'] as const;
const EXCLUDED = ['trainer_performance', 'nutritionist'] as const;

let originalFlags: { feature_key: string; enabled: number }[] = [];
const platformGymIds: string[] = [];
let gymId: string;
let otherGymId: string; // TEST_USER_ID is its admin too

async function setFlag(key: string, enabled: number) {
  await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled, key]);
  invalidateFeatureFlagsCache();
}

beforeAll(async () => {
  const { rows } = await db.query<{ feature_key: string; enabled: number }>(
    'SELECT feature_key, enabled FROM feature_flags WHERE feature_key IN (?, ?)', FLAGS);
  originalFlags = rows;
  for (const key of FLAGS) await setFlag(key, 1);

  gymId = await createTestGym('Expenses Gym');
  otherGymId = await createTestGym('Expenses Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  for (const role of [...READERS, ...EXCLUDED]) await createTestMembership(gymId, role, `expenses-${role}`);
});

afterAll(async () => {
  for (const f of originalFlags) await setFlag(f.feature_key, f.enabled);
  if (platformGymIds.length > 0) {
    await db.query(`DELETE FROM gyms WHERE id IN (${platformGymIds.map(() => '?').join(',')})`, platformGymIds);
  }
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

let sequence = 0;
const unique = (prefix: string) => `${prefix} ${++sequence}`;

/** 100.00 + 21.00 of tax, all of it deductible. */
const line = (overrides: object = {}) => ({
  description: 'Concept', quantity: '1', unit_price: '100', tax_rate: '21', deductible_tax_rate: '100', ...overrides,
});
/** 100.00 with no tax. */
const untaxed = (overrides: object = {}) => ({ description: 'Concept', unit_price: '100', tax_rate: '0', ...overrides });
const draft = (overrides: object = {}) => ({
  name: unique('Expense'), issue_date: '2026-03-10', lines: [untaxed()], ...overrides,
});
const payment = (amount: string, overrides: object = {}) => ({
  payment_date: '2026-03-15', amount, payment_method: 'bank_transfer', ...overrides,
});

async function createExpense(overrides: object = {}, gym = gymId) {
  const res = await call('post', '/expenses', draft(overrides), gym);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function createConfirmed(overrides: object = {}, gym = gymId) {
  const expense = await createExpense(overrides, gym);
  const res = await call('post', `/expenses/${expense.id}/confirm`, undefined, gym);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function pay(expenseId: number, amount: string, overrides: object = {}, gym = gymId) {
  const res = await call('post', `/expenses/${expenseId}/payments`, payment(amount, overrides), gym);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function createCategory(name = unique('Category'), gym = gymId) {
  const res = await call('post', '/expense-categories', { name }, gym);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

// ─── Access ──────────────────────────────────────────────────────────────────

describe('access', () => {
  it.each(['/expenses', '/expense-categories'])('%s answers 401 without a token', async (path) => {
    expect((await request.get(path).set('x-gym-id', gymId)).status).toBe(401);
  });

  it.each(['/expenses', '/expense-categories'])('%s answers 403 to a user with no membership in the gym', async (path) => {
    const stranger = await createTestGym('Expenses Stranger Gym');
    expect((await call('get', path, undefined, stranger)).status).toBe(403);
  });

  it.each(READERS)('%s reads expenses and categories but writes neither', async (role) => {
    const user = `expenses-${role}`;
    const category = await createCategory();
    const expense = await createConfirmed();
    const paid = await pay(expense.id, '10');
    const paymentPath = `/expenses/${expense.id}/payments/${paid.payments[0].id}`;

    for (const path of ['/expenses', `/expenses/${expense.id}`, '/expense-categories']) {
      expect((await as(user, 'get', path)).status, path).toBe(200);
    }
    const writes: [Method, string, object?][] = [
      ['post', '/expenses', draft()],
      ['put', `/expenses/${expense.id}`, { name: 'Changed' }],
      ['post', `/expenses/${expense.id}/confirm`],
      ['post', `/expenses/${expense.id}/cancel`],
      ['delete', `/expenses/${expense.id}`],
      ['post', `/expenses/${expense.id}/payments`, payment('1')],
      ['put', paymentPath, { amount: '5' }],
      ['delete', paymentPath],
      ['post', '/expense-categories', { name: unique('Refused') }],
      ['put', `/expense-categories/${category.id}`, { name: unique('Refused') }],
      ['delete', `/expense-categories/${category.id}`],
    ];
    for (const [method, path, body] of writes) {
      expect((await as(user, method, path, body)).status, `${method} ${path}`).toBe(403);
    }
  });

  it.each(EXCLUDED)('%s cannot read expenses or categories', async (role) => {
    expect((await as(`expenses-${role}`, 'get', '/expenses')).status).toBe(403);
    expect((await as(`expenses-${role}`, 'get', '/expense-categories')).status).toBe(403);
  });

  it.each(FLAGS)('answers 403 to an admin while %s is off', async (key) => {
    await setFlag(key, 0);
    try {
      expect((await call('get', '/expenses')).status).toBe(403);
      expect((await call('get', '/expense-categories')).status).toBe(403);
    } finally {
      await setFlag(key, 1);
    }
  });
});

describe('tenant isolation', () => {
  it("another gym's expense and payments are neither read nor written", async () => {
    const foreign = await createConfirmed({}, otherGymId);
    const foreignPaid = await pay(foreign.id, '40', {}, otherGymId);
    const foreignPayment = foreignPaid.payments[0].id;
    const own = await createConfirmed();

    const attempts: [Method, string, object?][] = [
      ['get', `/expenses/${foreign.id}`],
      ['put', `/expenses/${foreign.id}`, { name: 'Taken' }],
      ['post', `/expenses/${foreign.id}/confirm`],
      ['post', `/expenses/${foreign.id}/cancel`],
      ['delete', `/expenses/${foreign.id}`],
      ['post', `/expenses/${foreign.id}/payments`, payment('1')],
      ['put', `/expenses/${foreign.id}/payments/${foreignPayment}`, { amount: '1' }],
      ['delete', `/expenses/${foreign.id}/payments/${foreignPayment}`],
      // The same payment, reached through an expense the caller does own.
      ['put', `/expenses/${own.id}/payments/${foreignPayment}`, { amount: '1' }],
      ['delete', `/expenses/${own.id}/payments/${foreignPayment}`],
    ];
    for (const [method, path, body] of attempts) {
      expect((await call(method, path, body)).status, `${method} ${path}`).toBe(404);
    }

    const list = await call('get', '/expenses?limit=200');
    expect(list.body.items.map((e: any) => e.id)).not.toContain(foreign.id);
    const untouched = await call('get', `/expenses/${foreign.id}`, undefined, otherGymId);
    expect(untouched.body).toEqual(foreignPaid);
  });

  it("another gym's category is not usable on a line, nor editable, nor listed", async () => {
    const foreign = await createCategory(undefined, otherGymId);
    const own = await createExpense();

    expect((await call('post', '/expenses', draft({ lines: [untaxed({ category_id: foreign.id })] }))).status).toBe(400);
    expect((await call('put', `/expenses/${own.id}`, { lines: [untaxed({ category_id: foreign.id })] })).status).toBe(400);
    expect((await call('put', `/expense-categories/${foreign.id}`, { name: 'Taken' })).status).toBe(404);
    expect((await call('delete', `/expense-categories/${foreign.id}`)).status).toBe(404);

    const mine = await call('get', '/expense-categories');
    expect(mine.body.map((c: any) => c.id)).not.toContain(foreign.id);
    const theirs = await call('get', '/expense-categories', undefined, otherGymId);
    expect(theirs.body).toContainEqual(foreign);
  });

  it("a line id of another expense is refused and that expense keeps its line", async () => {
    const foreign = await createExpense({}, otherGymId);
    const sibling = await createExpense();
    const own = await createExpense();
    for (const id of [foreign.lines[0].id, sibling.lines[0].id]) {
      const res = await call('put', `/expenses/${own.id}`, { lines: [untaxed({ id, description: 'Taken' })] });
      expect(res.status).toBe(400);
    }
    expect((await call('get', `/expenses/${foreign.id}`, undefined, otherGymId)).body).toEqual(foreign);
    expect((await call('get', `/expenses/${sibling.id}`)).body).toEqual(sibling);
    expect((await call('get', `/expenses/${own.id}`)).body).toEqual(own);
  });
});

// ─── Expenses and lines ──────────────────────────────────────────────────────

describe('creating an expense', () => {
  it('starts as an unpaid draft whose totals add up its lines, each with its own category and deductible share', async () => {
    const category = await createCategory();
    const expense = await createExpense({
      number: 'F-2026-001',
      due_date: '2026-04-10',
      notes: 'Paid by transfer',
      lines: [
        // 3 x 33.3333 = 99.9999, less 10 % = 89.99991 -> 90.00; 21 % = 18.90; half deductible = 9.45
        line({ description: 'Phone', quantity: '3', unit_price: '33.3333', discount_percent: '10', deductible_tax_rate: '50', category_id: category.id }),
        // 19.99 at 10 % = 1.999 -> 2.00, none of it deductible
        line({ description: 'Meal', unit_price: '19.99', tax_rate: '10', deductible_tax_rate: '0' }),
        untaxed({ description: 'Insurance', unit_price: 50 }),
      ],
    });

    expect(expense).toMatchObject({
      number: 'F-2026-001', issue_date: '2026-03-10', due_date: '2026-04-10', notes: 'Paid by transfer',
      status: 'draft', payment_status: 'unpaid',
      base_amount: '159.99', tax_amount: '20.90', deductible_tax_amount: '9.45', total_amount: '180.89', total_paid: '0.00',
      created_by: 'Test User', modified_at: null, modified_by: null, payments: [],
    });
    expect(expense.created_at).toBeTruthy();
    expect(expense.lines).toMatchObject([
      {
        description: 'Phone', category_id: category.id, category_name: category.name,
        quantity: '3.000', unit_price: '33.3333', discount_percent: '10.00', base_amount: '90.00',
        tax_rate: '21.00', tax_amount: '18.90', deductible_tax_rate: '50.00', deductible_tax_amount: '9.45',
      },
      { description: 'Meal', category_id: null, base_amount: '19.99', tax_amount: '2.00', deductible_tax_rate: '0.00', deductible_tax_amount: '0.00' },
      { description: 'Insurance', category_id: null, base_amount: '50.00', tax_amount: '0.00', deductible_tax_amount: '0.00' },
    ]);
    expect((await call('get', `/expenses/${expense.id}`)).body).toEqual(expense);
  });

  it.each([
    ['no lines', { lines: [] }],
    ['no name', { name: '' }],
    ['no issue date', { issue_date: undefined }],
    ['an impossible date', { issue_date: '2026-02-30' }],
    ['tax with no deductible share', { lines: [line({ deductible_tax_rate: undefined })] }],
    ['a deductible share above 100', { lines: [line({ deductible_tax_rate: '100.01' })] }],
    ['a negative deductible share', { lines: [line({ deductible_tax_rate: '-1' })] }],
    ['too many decimals in the unit price', { lines: [untaxed({ unit_price: '1.00001' })] }],
    ['too many decimals in the quantity', { lines: [untaxed({ quantity: '1.0001' })] }],
    ['too many decimals in the tax rate', { lines: [line({ tax_rate: '21.001' })] }],
    ['a discount above 100', { lines: [untaxed({ discount_percent: '101' })] }],
    ['a quantity of zero', { lines: [untaxed({ quantity: '0' })] }],
  ])('refuses an expense with %s', async (_case, overrides) => {
    const res = await call('post', '/expenses', draft(overrides));
    expect(res.status, JSON.stringify(res.body)).toBe(400);
  });
});

describe('editing an expense', () => {
  it('takes lines as the whole list: a kept id is updated, a missing one logically deleted, one with no id added', async () => {
    const expense = await createExpense({
      lines: [untaxed({ description: 'Keep' }), untaxed({ description: 'Drop', unit_price: '7' })],
    });
    const [keep, drop] = expense.lines;

    const res = await call('put', `/expenses/${expense.id}`, {
      lines: [untaxed({ description: 'New', unit_price: '5' }), untaxed({ id: keep.id, description: 'Kept', unit_price: '20' })],
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: expense.name, issue_date: expense.issue_date, total_amount: '25.00', modified_by: 'Test User' });
    expect(res.body.lines).toMatchObject([
      { description: 'New', base_amount: '5.00' },
      { id: keep.id, description: 'Kept', base_amount: '20.00', created_at: keep.created_at, modified_by: 'Test User' },
    ]);
    const { rows } = await db.query<any>('SELECT description, deleted_at, deleted_by FROM expense_lines WHERE id = ?', [drop.id]);
    expect(rows[0]).toMatchObject({ description: 'Drop', deleted_by: 'Test User' });
    expect(rows[0].deleted_at).not.toBeNull();
  });

  it('leaves the lines alone when the request sends none, and clears a field sent as null', async () => {
    const expense = await createExpense({ due_date: '2026-04-01', number: 'A-1' });
    const res = await call('put', `/expenses/${expense.id}`, { name: 'Renamed', due_date: null });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Renamed', due_date: null, number: 'A-1', lines: expense.lines });
    expect((await call('put', `/expenses/${expense.id}`, { lines: [] })).status).toBe(400);
  });
});

describe('status', () => {
  it('goes from draft to confirmed to cancelled, and not back', async () => {
    const { id } = await createExpense();
    expect((await call('post', `/expenses/${id}/confirm`)).body).toMatchObject({ status: 'confirmed', payment_status: 'unpaid' });
    expect((await call('post', `/expenses/${id}/confirm`)).status).toBe(409);
    expect((await call('post', `/expenses/${id}/cancel`)).body.status).toBe('cancelled');
    expect((await call('post', `/expenses/${id}/confirm`)).status).toBe(409);
    expect((await call('put', `/expenses/${id}`, { name: 'Late' })).status).toBe(409);
    expect((await call('get', `/expenses/${id}`)).body.status).toBe('cancelled');
  });

  it('a draft can be cancelled', async () => {
    const { id } = await createExpense();
    expect((await call('post', `/expenses/${id}/cancel`)).body.status).toBe('cancelled');
  });

  it('deletion is logical: the expense leaves the API and its row stays, signed', async () => {
    const { id, name } = await createExpense();
    expect((await call('delete', `/expenses/${id}`)).status).toBe(204);
    expect((await call('get', `/expenses/${id}`)).status).toBe(404);
    expect((await call('get', `/expenses?q=${encodeURIComponent(name)}`)).body.items.map((e: any) => e.id)).not.toContain(id);
    const { rows } = await db.query<any>('SELECT deleted_at, deleted_by FROM expenses WHERE id = ?', [id]);
    expect(rows[0].deleted_at).not.toBeNull();
    expect(rows[0].deleted_by).toBe('Test User');
  });
});

// ─── Payment terms ───────────────────────────────────────────────────────────

describe('payment method and terms', () => {
  it('works the due date out from the terms unless one is sent', async () => {
    const computed = await createExpense({ issue_date: '2026-01-31', payment_method: 'direct_debit', payment_terms_days: 30 });
    expect(computed).toMatchObject({ payment_method: 'direct_debit', payment_terms_days: 30, due_date: '2026-03-02', payment_date: null, occurrence_date: null });
    expect(await createExpense({ payment_terms_days: 30, due_date: '2026-03-20' })).toMatchObject({ due_date: '2026-03-20' });
    expect(await createExpense()).toMatchObject({ payment_method: null, payment_terms_days: null, due_date: null });

    const put = async (body: object) => (await call('put', `/expenses/${computed.id}`, body)).body;
    expect(await put({ payment_terms_days: 0 })).toMatchObject({ due_date: '2026-01-31' });
    expect(await put({ name: 'Renamed' })).toMatchObject({ due_date: '2026-01-31', payment_terms_days: 0, payment_method: 'direct_debit' });
    expect(await put({ payment_terms_days: null, due_date: null })).toMatchObject({ due_date: null, payment_terms_days: null });
  });

  it.each([['payment_method', 'cheque'], ['payment_terms_days', -1], ['payment_terms_days', 1.5], ['payment_terms_days', 366]])(
    'refuses %s = %s', async (field, value) => {
      expect((await call('post', '/expenses', draft({ [field]: value }))).status).toBe(400);
    });

  it('offers each supplier with its defaults, and a later change of them leaves the expense alone', async () => {
    const { insertId } = await db.query(
      "INSERT INTO suppliers (gym_id, supplier_type, name, default_payment_method, payment_terms_days) VALUES (?, 'company', 'Terms', 'card', 15)", [gymId]);
    const offered = (await call('get', '/expenses/options')).body.suppliers.find((s: any) => s.id === insertId);
    expect(offered).toMatchObject({ default_payment_method: 'card', payment_terms_days: 15 });
    const { id } = await createExpense({ supplier_id: insertId, payment_method: 'card', payment_terms_days: 15 });
    await db.query("UPDATE suppliers SET default_payment_method = 'cash', payment_terms_days = 60 WHERE id = ?", [insertId]);
    expect((await call('get', `/expenses/${id}`)).body).toMatchObject({ payment_method: 'card', payment_terms_days: 15, due_date: '2026-03-25' });
  });
});

// ─── Payments ────────────────────────────────────────────────────────────────

describe('payments', () => {
  it('several payments, each with its own data, take the expense from unpaid to paid and back', async () => {
    const { id } = await createConfirmed({ lines: [line()] }); // 121.00
    const first = await pay(id, '21.50', { payment_method: 'cash', reference: 'R-1' });
    expect(first).toMatchObject({ status: 'confirmed', payment_status: 'partially_paid', total_paid: '21.50', payment_date: null });
    const second = await pay(id, '99.50', { payment_date: '2026-04-01', payment_method: 'direct_debit' });
    expect(second).toMatchObject({ payment_status: 'paid', total_paid: '121.00', payment_date: '2026-04-01' });
    expect(second.payments).toMatchObject([
      { payment_date: '2026-03-15', amount: '21.50', payment_method: 'cash', reference: 'R-1', created_by: 'Test User' },
      { payment_date: '2026-04-01', amount: '99.50', payment_method: 'direct_debit', reference: null },
    ]);

    const [cash, debit] = second.payments;
    const lowered = await call('put', `/expenses/${id}/payments/${cash.id}`, { amount: '20', payment_method: 'card' });
    expect(lowered.status).toBe(200);
    expect(lowered.body).toMatchObject({ payment_status: 'partially_paid', total_paid: '119.50', payment_date: null });
    expect(lowered.body.payments[0]).toMatchObject({ amount: '20.00', payment_method: 'card', reference: 'R-1', modified_by: 'Test User' });

    await call('delete', `/expenses/${id}/payments/${debit.id}`);
    const last = await call('delete', `/expenses/${id}/payments/${cash.id}`);
    expect(last.body).toMatchObject({ payment_status: 'unpaid', total_paid: '0.00', payments: [] });
    const { rows } = await db.query<any>(
      'SELECT deleted_by FROM expense_payments WHERE expense_id = ? AND deleted_at IS NOT NULL', [id]);
    expect(rows).toEqual([{ deleted_by: 'Test User' }, { deleted_by: 'Test User' }]);
  });

  it('only a confirmed expense takes them', async () => {
    const { id } = await createExpense();
    expect((await call('post', `/expenses/${id}/payments`, payment('1'))).status).toBe(409);
    await call('post', `/expenses/${id}/cancel`);
    expect((await call('post', `/expenses/${id}/payments`, payment('1'))).status).toBe(409);
    expect((await call('get', `/expenses/${id}`)).body.payments).toEqual([]);
  });

  it('they never exceed the total, whether added or edited', async () => {
    const { id } = await createConfirmed(); // 100.00
    const { payments: [first] } = await pay(id, '60');
    const added = await call('post', `/expenses/${id}/payments`, payment('40.01'));
    expect(added.status).toBe(409);
    expect(added.body.code).toBe('expense_overpaid');

    await pay(id, '30');
    const edited = await call('put', `/expenses/${id}/payments/${first.id}`, { amount: '70.01' });
    expect(edited.status).toBe(409);
    expect(edited.body.code).toBe('expense_overpaid');
    expect((await call('put', `/expenses/${id}/payments/${first.id}`, { amount: '70' })).body.payment_status).toBe('paid');
  });

  it('two concurrent payments that together exceed the total: exactly one succeeds', async () => {
    const { id } = await createConfirmed();
    const results = await Promise.all([
      call('post', `/expenses/${id}/payments`, payment('60')),
      call('post', `/expenses/${id}/payments`, payment('60')),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe('expense_overpaid');
    expect((await call('get', `/expenses/${id}`)).body.total_paid).toBe('60.00');
  });

  it('an edit cannot bring the total below what is paid', async () => {
    const { id, lines: [only] } = await createConfirmed();
    await pay(id, '60');
    const res = await call('put', `/expenses/${id}`, { name: 'Lowered', lines: [untaxed({ id: only.id, unit_price: '59.99' })] });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('expense_total_below_paid');
    expect((await call('get', `/expenses/${id}`)).body).toMatchObject({ total_amount: '100.00' });
    const exact = await call('put', `/expenses/${id}`, { lines: [untaxed({ id: only.id, unit_price: '60' })] });
    expect(exact.body).toMatchObject({ total_amount: '60.00', payment_status: 'paid' });
  });

  it('an expense with payments is neither cancelled nor deleted until they are removed', async () => {
    const { id } = await createConfirmed();
    const { payments: [only] } = await pay(id, '10');
    for (const res of [await call('post', `/expenses/${id}/cancel`), await call('delete', `/expenses/${id}`)]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('expense_has_payments');
    }
    expect((await call('get', `/expenses/${id}`)).body.status).toBe('confirmed');
    await call('delete', `/expenses/${id}/payments/${only.id}`);
    expect((await call('post', `/expenses/${id}/cancel`)).status).toBe(200);
  });

  it.each([
    ['an unknown method', { payment_method: 'bitcoin' }],
    ['no date', { payment_date: undefined }],
    ['an amount of zero', { amount: '0' }],
    ['too many decimals in the amount', { amount: '1.001' }],
  ])('refuses a payment with %s', async (_case, overrides) => {
    const { id } = await createConfirmed();
    const res = await call('post', `/expenses/${id}/payments`, payment('10', overrides));
    expect(res.status).toBe(400);
  });
});

// ─── List ────────────────────────────────────────────────────────────────────

describe('GET /expenses', () => {
  let listGym: string;
  let categoryId: number;
  const names = async (query: string) => {
    const res = await call('get', `/expenses?${query}`, undefined, listGym);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.total).toBe(res.body.items.length);
    return res.body.items.map((e: any) => e.name).sort();
  };

  beforeAll(async () => {
    listGym = await createTestGym('Expenses List Gym');
    await createTestMembership(listGym, 'admin');
    categoryId = (await createCategory('Rent', listGym)).id;
    await createExpense({ name: 'January', number: 'INV-77', issue_date: '2026-01-31' }, listGym);
    // Two lines in the category: the expense must still be listed once.
    const february = await createConfirmed({
      name: 'February', issue_date: '2026-02-01',
      lines: [untaxed({ category_id: categoryId }), untaxed({ category_id: categoryId }), untaxed()],
    }, listGym);
    const march = await createConfirmed({ name: 'March', issue_date: '2026-03-01' }, listGym);
    await pay(february.id, '50', {}, listGym);
    await pay(february.id, '25', {}, listGym);
    await pay(march.id, '100', {}, listGym);
    const april = await createExpense({ name: 'April', issue_date: '2026-04-01' }, listGym);
    await call('post', `/expenses/${april.id}/cancel`, undefined, listGym);
  });

  it('filters by text, status, payment status, category and issue date', async () => {
    expect(await names('q=inv-7')).toEqual(['January']);
    expect(await names('q=arch')).toEqual(['March']);
    expect(await names('status=draft')).toEqual(['January']);
    expect(await names('status=confirmed')).toEqual(['February', 'March']);
    expect(await names('status=cancelled')).toEqual(['April']);
    expect(await names('payment_status=partially_paid')).toEqual(['February']);
    expect(await names('payment_status=paid')).toEqual(['March']);
    expect(await names('payment_status=unpaid')).toEqual(['April', 'January']);
    expect(await names(`category_id=${categoryId}`)).toEqual(['February']);
    expect(await names('from=2026-02-01&to=2026-03-01')).toEqual(['February', 'March']);
    expect(await names('status=confirmed&from=2026-02-02')).toEqual(['March']);
  });

  it('shows the totals of an expense with several lines and payments without multiplying them', async () => {
    const res = await call('get', `/expenses?category_id=${categoryId}`, undefined, listGym);
    expect(res.body.items[0]).toMatchObject({ base_amount: '300.00', total_amount: '300.00', total_paid: '75.00', categories: ['Rent'] });
  });

  it('pages, and total counts every match rather than the page', async () => {
    const first = await call('get', '/expenses?limit=3', undefined, listGym);
    const second = await call('get', '/expenses?limit=3&offset=3', undefined, listGym);
    expect([first.body.total, second.body.total]).toEqual([4, 4]);
    expect([first.body.items.length, second.body.items.length]).toEqual([3, 1]);
    expect(new Set([...first.body.items, ...second.body.items].map((e: any) => e.id)).size).toBe(4);
  });

  it('refuses an unknown status', async () => {
    expect((await call('get', '/expenses?status=lost', undefined, listGym)).status).toBe(400);
  });
});

// ─── Categories ──────────────────────────────────────────────────────────────

describe('categories', () => {
  it("renaming one gym's category leaves the same category of another gym as it was", async () => {
    const name = unique('Shared');
    const mine = await createCategory(name);
    const theirs = await createCategory(name, otherGymId);
    const renamed = await call('put', `/expense-categories/${mine.id}`, { name: `${name} mine` });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: `${name} mine`, status: 'active', created_by: 'Test User', modified_by: 'Test User' });
    const list = await call('get', '/expense-categories', undefined, otherGymId);
    expect(list.body).toContainEqual(theirs);
  });

  it('a name is unique among the live ones and free again after a deletion', async () => {
    const category = await createCategory();
    const other = await createCategory();
    expect((await call('post', '/expense-categories', { name: category.name })).status).toBe(409);
    expect((await call('put', `/expense-categories/${other.id}`, { name: category.name })).status).toBe(409);

    expect((await call('delete', `/expense-categories/${category.id}`)).status).toBe(204);
    const { rows } = await db.query<any>('SELECT deleted_at, deleted_by FROM expense_categories WHERE id = ?', [category.id]);
    expect(rows[0].deleted_at).not.toBeNull();
    expect(rows[0].deleted_by).toBe('Test User');

    const again = await createCategory(category.name);
    expect(again.id).not.toBe(category.id);
    expect((await call('delete', `/expense-categories/${again.id}`)).status).toBe(204);
  });

  it('one in use cannot be deleted; once no live line has it, it can', async () => {
    const category = await createCategory();
    const expense = await createExpense({ lines: [untaxed({ category_id: category.id })] });
    const refused = await call('delete', `/expense-categories/${category.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('expense_category_in_use');

    await call('put', `/expenses/${expense.id}`, { lines: [untaxed({ id: expense.lines[0].id, category_id: null })] });
    expect((await call('delete', `/expense-categories/${category.id}`)).status).toBe(204);
    // A deleted one is not usable any more.
    expect((await call('post', '/expenses', draft({ lines: [untaxed({ category_id: category.id })] }))).status).toBe(400);
  });

  it('an inactive one is refused on a new line and kept by the line that has it', async () => {
    const category = await createCategory();
    const expense = await createExpense({ lines: [untaxed({ category_id: category.id }), untaxed()] });
    const [holder, plain] = expense.lines;
    expect((await call('put', `/expense-categories/${category.id}`, { status: 'inactive' })).body.status).toBe('inactive');

    const kept = untaxed({ id: holder.id, category_id: category.id, description: 'Edited' });
    expect((await call('post', '/expenses', draft({ lines: [untaxed({ category_id: category.id })] }))).status).toBe(400);
    expect((await call('put', `/expenses/${expense.id}`, { lines: [kept, untaxed({ category_id: category.id })] })).status).toBe(400);
    expect((await call('put', `/expenses/${expense.id}`, { lines: [kept, untaxed({ id: plain.id, category_id: category.id })] })).status).toBe(400);

    const res = await call('put', `/expenses/${expense.id}`, { lines: [kept, untaxed({ id: plain.id })] });
    expect(res.status).toBe(200);
    expect(res.body.lines[0]).toMatchObject({ id: holder.id, category_id: category.id, description: 'Edited' });
  });

  it('a new gym starts with the 16 initial categories, all active', async () => {
    caller.superadmin = true;
    let created;
    try {
      created = await request.post('/platform/gyms').set('Authorization', TEST_AUTH_HEADER)
        .send({ ...GYM_REGISTRATION_FIELDS, name: `Test Expenses ${Date.now()}` });
    } finally {
      caller.superadmin = false;
    }
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    platformGymIds.push(created.body.id);
    await createTestMembership(created.body.id, 'admin');

    const res = await call('get', '/expense-categories?status=active', undefined, created.body.id);
    expect(res.body).toHaveLength(16);
    expect(res.body.map((c: any) => c.name).sort()).toEqual([...DEFAULT_EXPENSE_CATEGORIES].sort());
  });
});

// ─── Supplier ────────────────────────────────────────────────────────────────

describe('the supplier of an expense', () => {
  async function insertSupplier(status = 'active', gym = gymId) {
    const name = unique('Supplier');
    const { insertId: id } = await db.query(
      "INSERT INTO suppliers (gym_id, supplier_type, name, status) VALUES (?, 'company', ?, ?)", [gym, name, status]);
    return { id, name, status };
  }
  async function insertDeletedSupplier() {
    const supplier = await insertSupplier();
    await db.query('UPDATE suppliers SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [supplier.id]);
    return supplier;
  }

  it('is optional, is shown by name, and can be changed and removed', async () => {
    const [first, second] = [await insertSupplier(), await insertSupplier()];
    expect(await createExpense()).toMatchObject({ supplier_id: null, supplier_name: null });
    const { id } = await createExpense({ supplier_id: first.id });
    expect((await call('get', `/expenses/${id}`)).body).toMatchObject({ supplier_id: first.id, supplier_name: first.name });
    expect((await call('put', `/expenses/${id}`, { supplier_id: second.id })).body).toMatchObject({ supplier_name: second.name });
    expect((await call('put', `/expenses/${id}`, { name: 'Renamed' })).body.supplier_id).toBe(second.id);
    expect((await call('put', `/expenses/${id}`, { supplier_id: null })).body.supplier_id).toBeNull();
  });

  it("another gym's, a deleted or an inactive one is refused", async () => {
    const own = await createExpense();
    for (const { id: supplier_id } of [await insertSupplier('active', otherGymId), await insertDeletedSupplier(), await insertSupplier('inactive')]) {
      expect((await call('post', '/expenses', draft({ supplier_id }))).status).toBe(400);
      expect((await call('put', `/expenses/${own.id}`, { supplier_id })).status).toBe(400);
    }
    expect((await call('get', `/expenses/${own.id}`)).body).toEqual(own);
  });

  it('the one it has is kept when it becomes inactive', async () => {
    const supplier = await insertSupplier();
    const { id } = await createExpense({ supplier_id: supplier.id });
    await db.query("UPDATE suppliers SET status = 'inactive' WHERE id = ?", [supplier.id]);
    const res = await call('put', `/expenses/${id}`, { name: 'Edited', supplier_id: supplier.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ name: 'Edited', supplier_id: supplier.id });
  });

  it("GET /expenses/options offers the gym's own suppliers, without the deleted ones", async () => {
    const active = await insertSupplier();
    const inactive = await insertSupplier('inactive');
    const hidden = [await insertDeletedSupplier(), await insertSupplier('active', otherGymId)];
    const res = await as('expenses-accountant', 'get', '/expenses/options');
    expect(res.status).toBe(200);
    expect(res.body.suppliers).toEqual(expect.arrayContaining(
      [active, inactive].map((s) => ({ ...s, default_payment_method: null, payment_terms_days: null }))));
    const ids = res.body.suppliers.map((s: any) => s.id);
    for (const { id } of hidden) expect(ids).not.toContain(id);
  });
});

// ─── Audit ───────────────────────────────────────────────────────────────────

it('an expense write is recorded in the audit log', async () => {
  const { id } = await createConfirmed();
  await pay(id, '10');
  const actions = await eventually(
    async () => (await db.query<{ action: string }>(
      "SELECT action FROM audit_logs WHERE gym_id = ? AND entity_type = 'expense' AND entity_id = ?", [gymId, String(id)],
    )).rows.map((r) => r.action).sort(),
    (found) => found.length >= 3,
  );
  expect(actions).toEqual(['add_payment', 'confirm', 'create']);
});
