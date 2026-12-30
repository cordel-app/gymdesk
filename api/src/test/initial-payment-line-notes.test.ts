// #4853 — the notes the Summary shows with each Initial Payment line are the ones its Billing Event
// line keeps and its receipt and invoices print. #4855 — so do the lines of a future payment. Integration against real MySQL; only the payment
// provider's `createPaymentRequest` and the private bucket are stubbed.
import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, Buffer>();
vi.mock('../infra/private-storage', () => ({
  isPrivateStorageConfigured: () => true,
  putPrivateDocument: async (key: string, body: Buffer) => {
    if (stored.has(key)) throw new Error('already exists');
    stored.set(key, body); return key;
  },
  getPrivateDocument: async (key: string) => ({ body: stored.get(key)!, contentType: 'application/pdf' }),
  privateObjectExists: async (key: string) => stored.has(key),
}));
vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => Object.assign(Object.create(mod.getPaymentProvider()), {
      createPaymentRequest: async (p: { orderId: string }) => ({ providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x' }),
    }),
  };
});

import { ensurePaidEventDocuments } from '../api/paid-event-documents';
import { materialiseScheduledEvents } from '../api/product-set-configuration';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, dueOffCalendarStart, request, TEST_AUTH_HEADER } from './helpers';
import { withMemberPay } from './memberPay';

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let gymId: string;
const staff = (method: 'get' | 'post', path: string) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

/** What a PDF draws, its strings one per line, so a wrapped note reads as consecutive ones. */
function drawn(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    try {
      const body = inflateSync(pdf.subarray(start, raw.indexOf('endstream', start))).toString('latin1');
      for (const s of body.matchAll(/<([0-9A-F]+)> Tj/g)) out.push(new TextDecoder('windows-1252').decode(Buffer.from(s[1], 'hex')));
    } catch { /* not a flate stream */ }
  }
  return out.join('\n');
}
const pdfOf = async (path: string) => {
  const r = await staff('get', path).buffer(true).parse((res: any, cb: any) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  expect(r.status).toBe(200);
  return drawn(r.body);
};

const dmy = (iso: string) => iso.split('-').reverse().join('/');
const firstOfNextMonth = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
};

/** A 40 € monthly plan collecting `prepaid` periods up front, with a one-off Product it discounts 20%. */
async function cart(
  startsAt: string, prepaid: number, locale: string | null = null,
  /** Adds to the plan before it is bought; answers the Promotions to apply. */
  extend?: (planId: number) => Promise<number[]>,
): Promise<number> {
  const { insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'once', 'active', 'public', 'EUR', '100.00', 'inclusive')`, [gymId, `Kit ${uniq()}`]);
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', 0, 12, 0, ?)`, [gymId, `Notes Plan ${uniq()}`, prepaid]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 40, '2025-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  await db.query(`INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, action, value)
     VALUES (?, ?, ?, 1, 'percentage_discount', 20)`, [gymId, planId, productId]);
  const promotionIds = extend ? await extend(planId) : [];
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email, preferred_locale) VALUES (?, ?, ?, ?)',
    [gymId, 'Notes Member', `notes-${uniq()}@test.com`, locale]);
  if (promotionIds.length > 0) {
    const assigned = await staff('post', `/membership-plans/${planId}/assign`)
      .send({ owner_member_id: memberId, beneficiary_member_ids: [memberId], starts_at: startsAt, promotion_ids: promotionIds });
    expect(assigned.status).toBe(201);
    return Number((await db.query<any>('SELECT id FROM product_sets WHERE owner_member_id = ?', [memberId])).rows[0].id);
  }
  const res = await staff('post', '/product-sets').send({ member_id: memberId, membership_plan_id: planId, starts_at: startsAt });
  expect(res.status).toBe(201);
  return Number(res.body.id);
}

const review = async (setId: number) => {
  const r = await staff('get', `/product-sets/${setId}/review`);
  expect(r.status).toBe(200);
  return r.body.initial_payment.lines as any[];
};

/** Save & Pay, the member's payment completed, and the documents a paid event is given. */
async function pay(setId: number): Promise<number> {
  const res = await withMemberPay(await staff('post', `/product-sets/${setId}/save-and-pay`).send({}));
  expect(res.status).toBe(201);
  await db.query(`UPDATE payment_requests SET status = 'completed', completed_at = UTC_TIMESTAMP() WHERE id = ?`, [res.body.payment_request_id]);
  expect((await ensurePaidEventDocuments(gymId, res.body.billing_event_id)).failed).toBe(false);
  return Number(res.body.billing_event_id);
}

const detailLines = async (eventId: number) => {
  const r = await staff('get', `/payments/billing-events/${eventId}`);
  expect(r.status).toBe(200);
  return r.body.lines as any[];
};
const NOTE_FIELDS = ['fee_split', 'effective_date', 'scheduled_amount', 'prepaid', 'waived',
  'prepaid_periods', 'prepaid_cadence', 'prepaid_breakdown', 'session_allowance', 'proration'];
const notesOf = (line: any) => Object.fromEntries(NOTE_FIELDS.map((k) => [k, line[k]]));

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-4853';
  gymId = await createTestGym('Line Notes Gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  // A rectifying invoice refers to the full one, which refers to the simplified one it replaced.
  await db.query('DELETE FROM invoices WHERE gym_id = ? AND related_invoice_id IS NOT NULL', [gymId]);
  await db.query('DELETE FROM invoices WHERE gym_id = ? AND replaces_invoice_id IS NOT NULL', [gymId]);
  await db.query('DELETE FROM invoices WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a Membership Fee that starts mid-period and collects a prepayment', () => {
  let shown: any[];
  let eventId: number;

  beforeAll(async () => {
    const setId = await cart(dueOffCalendarStart(), 2);
    shown = await review(setId);
    eventId = await pay(setId);
  });

  it('each Billing Event line keeps the notes the Summary showed with it', async () => {
    const lines = await detailLines(eventId);
    expect(lines.map((l) => l.item_name)).toEqual(shown.map((l) => l.name));
    const fees = shown.filter((l) => l.fee_split);
    expect(fees).toHaveLength(2);
    lines.forEach((l, i) => {
      expect(l.reasons).toEqual(shown[i].reasons);
      if (shown[i].fee_split) expect(l.notes).toEqual(notesOf(shown[i]));
      else expect(l.notes).toBeNull();
    });
  });

  it('the receipt, the simplified and the full invoice print them, and a rectifying invoice does not', async () => {
    const prorated = shown.find((l) => l.fee_split?.prorated).fee_split.prorated;
    const notes = [
      `Periodo prorrateado ${dmy(prorated.start)} – ${dmy(prorated.end)}: ${prorated.days} de ${prorated.period_days} días · ${prorated.amount.toFixed(2)} €`,
      'Prepago de 2 meses',
      'Beneficio 20% de descuento',
      `Prorrateo: ${prorated.days} de ${prorated.period_days} días`,
    ];
    const { rows: [simplified] } = await db.query<any>(
      "SELECT id FROM invoices WHERE billing_event_id = ? AND invoice_type = 'simplified'", [eventId]);
    const full = await staff('post', `/payments/billing-events/${eventId}/invoices`)
      .send({ invoice_type: 'full', customer_name: 'C', customer_tax_id: '12345678Z', customer_address: 'Street 1' });
    expect(full.status).toBe(201);
    for (const path of [`/payments/${eventId}/receipt`, `/payments/invoices/${simplified.id}/pdf`, `/payments/invoices/${full.body.id}/pdf`]) {
      const text = await pdfOf(path);
      for (const n of notes) expect(text).toContain(n);
      expect(text).toContain('Periodos completos prepagados (2)');
      // Beneath its own line: the Product's treatment follows the Product, not the fee.
      const kit = shown.find((l) => !l.fee_split).name;
      expect(text.indexOf('Beneficio 20%')).toBeGreaterThan(text.indexOf(kit));
    }
    const rect = await staff('post', `/payments/invoices/${full.body.id}/rectify`).send({ reason: 'wrong customer' });
    expect(rect.status).toBe(201);
    const text = await pdfOf(`/payments/invoices/${rect.body.id}/pdf`);
    expect(text).toContain('FACTURA RECTIFICATIVA');
    for (const n of notes) expect(text).not.toContain(n);
  });
});

describe('an item that starts later', () => {
  it('keeps and prints that it was collected now, in the member\'s language and the gym\'s date format', async () => {
    await db.query("UPDATE gyms SET date_format = 'YYYY-MM-DD' WHERE id = ?", [gymId]);
    const start = firstOfNextMonth();
    const setId = await cart(start, 0, 'ca');
    const fee = (await review(setId)).find((l) => l.kind === 'membership_fee');
    expect((await staff('post', `/product-sets/${setId}/initial-payment/prepay`).send({ line_key: fee.line_key })).status).toBe(200);
    const shown = (await review(setId)).find((l) => l.line_key === fee.line_key);
    const eventId = await pay(setId);

    const line = (await detailLines(eventId)).find((l) => l.kind === 'membership_fee');
    expect(line.notes).toEqual(notesOf(shown));
    expect(line.notes).toMatchObject({ effective_date: start, scheduled_amount: 40, prepaid: true });
    expect(await pdfOf(`/payments/${eventId}/receipt`)).toContain(`Comença el ${start}: es cobren 40.00 € ara`);
  });
});

/** #4855 — the plan's scheduled (future) Billing Events, soonest first; its one-off Product is billed apart. */
const scheduledIds = async (setId: number) => (await db.query<any>(
  `SELECT id FROM billing_events WHERE product_set_id = ? AND event_type = 'charge_created' AND schedule_id IS NOT NULL ORDER BY billing_date, id`, [setId])).rows
  .map((r: any) => Number(r.id));

/** Staff collect a scheduled Billing Event with Pay now, and it is given its documents. */
async function payNow(eventId: number) {
  const res = await staff('post', `/payments/billing-events/${eventId}/pay-now`).send({ method: 'cash' });
  expect([res.status, res.body.error]).toEqual([201, undefined]);
  await vi.waitFor(async () => {
    const { rows } = await db.query<any>("SELECT id FROM invoices WHERE billing_event_id = ? AND payment_status = 'paid'", [eventId]);
    expect(rows).toHaveLength(1);
  });
}

describe('a future payment', () => {
  let eventId: number;
  let lines: any[];
  const locker = `Locker ${uniq()}`;
  const sessions = `PT ${uniq()}`;
  const promotion = `Autumn ${uniq()}`;

  beforeAll(async () => {
    await db.query("UPDATE gyms SET date_format = 'DD/MM/YYYY' WHERE id = ?", [gymId]);
    // Starts mid-month next month, so its first scheduled charge is a prorated one.
    const start = `${firstOfNextMonth().slice(0, 8)}10`;
    const setId = await cart(start, 0, null, async (planId) => {
      const product = async (name: string, type: string, frequency: string, amount: number) => (await db.query(
        `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
         VALUES (?, ?, ?, ?, 'active', 'public', 'EUR', ?, 'inclusive')`, [gymId, name, type, frequency, amount])).insertId;
      const lockerId = await product(locker, 'service', 'month', 15);
      await db.query(`INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity, action,
          direct_adjustment_action, direct_adjustment_value) VALUES (?, ?, ?, 1, 'no_benefit', 'percentage_discount', 10)`, [gymId, planId, lockerId]);
      await db.query(`INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity, frequency)
        VALUES (?, ?, ?, 2, 'week')`, [gymId, planId, await product(sessions, 'sessions', 'per_session', 30)]);
      const { insertId: promotionId } = await db.query(
        `INSERT INTO promotions (gym_id, name, lifecycle_status, stackable, only_applicable_for_new_members,
            starts_at, ends_at, free_months, paid_months, bonus_months, pay_beforehand_months)
         VALUES (?, ?, 'active', 1, 0, '2025-01-01', '2099-12-31', 0, 0, 0, 0)`, [gymId, promotion]);
      await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)', [gymId, promotionId, planId]);
      await db.query(`INSERT INTO promotion_periodical (gym_id, promotion_id, product_id, quantity, action, value)
        VALUES (?, ?, ?, 1, 'percentage_discount', 50)`, [gymId, promotionId, lockerId]);
      return [promotionId];
    });
    expect((await staff('post', `/product-sets/${setId}/activate`).send({})).status).toBe(200);
    [eventId] = await scheduledIds(setId);
    lines = await detailLines(eventId);
  });
  const line = (name: string) => lines.find((l) => l.item_name === name);

  it('its Billing Event lines state their proration, sessions, Promotion and manual adjustment', () => {
    const fee = lines.find((l) => l.kind === 'membership_fee');
    expect(fee.notes.fee_split.prorated).toMatchObject({ start: `${firstOfNextMonth().slice(0, 8)}10`, amount: Number(fee.amount) });
    expect(fee.notes.proration.days).toBeLessThan(fee.notes.proration.period_days);
    expect(line(locker).notes.proration).toEqual(fee.notes.proration);
    expect(line(locker).reasons.map((r: any) => [r.type, r.value])).toEqual(
      expect.arrayContaining([['discount', 50], ['manual_adjustment', 10]]));
    expect(line(sessions).notes.session_allowance).toMatchObject({ per_renewal: 2, frequency: 'week' });
  });

  it('its receipt and invoices print the same notes beneath the same lines', async () => {
    await payNow(eventId);
    const { rows: [simplified] } = await db.query<any>(
      "SELECT id FROM invoices WHERE billing_event_id = ? AND invoice_type = 'simplified'", [eventId]);
    const full = await staff('post', `/payments/billing-events/${eventId}/invoices`)
      .send({ invoice_type: 'full', customer_name: 'C', customer_tax_id: '12345678Z', customer_address: 'Street 1' });
    expect(full.status).toBe(201);
    const { proration } = line(locker).notes;
    const expected: Array<[string, string]> = [
      [lines.find((l) => l.kind === 'membership_fee').item_name, 'Periodo prorrateado '],
      [locker, `Promoción ${promotion}`],
      [locker, 'Ajuste manual: 10% de descuento'],
      [locker, `Prorrateo: ${proration.days} de ${proration.period_days} días`],
      [sessions, `${line(sessions).quantity} sesiones = 2 por semana`],
    ];
    for (const path of [`/payments/${eventId}/receipt`, `/payments/invoices/${simplified.id}/pdf`, `/payments/invoices/${full.body.id}/pdf`]) {
      const text = await pdfOf(path);
      const names = lines.map((l) => text.indexOf(l.item_name)).sort((a, b) => a - b);
      for (const [item, note] of expected) {
        const from = text.indexOf(item);
        const to = names.find((n) => n > from) ?? text.length;
        expect(from).toBeGreaterThan(-1);
        expect(text.slice(from, to)).toContain(note);
      }
    }
  });
});

describe('a future payment whose fee was pre-paid', () => {
  it('prints on its receipt when, how much and by which Billing Event it was', async () => {
    const locker = `Prepaid locker ${uniq()}`;
    const setId = await cart(firstOfNextMonth(), 0, null, async (planId) => {
      const { insertId } = await db.query(
        `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
         VALUES (?, ?, 'service', 'month', 'active', 'public', 'EUR', 15, 'inclusive')`, [gymId, locker]);
      await db.query(`INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity, action)
        VALUES (?, ?, ?, 1, 'no_benefit')`, [gymId, planId, insertId]);
      return [];
    });
    const fee = (await review(setId)).find((l) => l.kind === 'membership_fee');
    expect((await staff('post', `/product-sets/${setId}/initial-payment/prepay`).send({ line_key: fee.line_key })).status).toBe(200);
    const initialId = await pay(setId);
    // 22:30 UTC in June is already the next day in the gym's zone.
    await db.query("UPDATE payment_requests SET completed_at = '2026-06-30 22:30:00' WHERE billing_event_id = ?", [initialId]);
    await db.transaction((tx) => materialiseScheduledEvents(tx, { gymId, productSetId: setId, today: new Date().toISOString().slice(0, 10) }));

    const [eventId] = await scheduledIds(setId);
    expect((await detailLines(eventId)).find((l) => l.kind === 'membership_fee')).toMatchObject({ amount: '0.00', prepaid_by_event_id: initialId });
    await payNow(eventId);
    expect(await pdfOf(`/payments/${eventId}/receipt`))
      .toContain(`Prepagado el 01/07/2026: 40.00 EUR (evento de facturación n.º ${initialId})`);
  });
});
