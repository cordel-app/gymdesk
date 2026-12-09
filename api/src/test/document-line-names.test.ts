// #4176 — Receipts, Simplified Invoices and Full Invoices name each Plan or Product line in the
// member's language: that translation, else English, independently per line. Real MySQL; the
// private bucket is an in-memory map so the stored invoice PDFs can be read back.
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

import { db } from '../infra/db';
import { loadInvoiceFigures } from '../api/invoice-figures';
import { receiptPdf } from '../api/receipt-documents';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request, ensureTestProductSet, legacyAssignmentQuery,
} from './helpers';

afterAll(async () => { await cleanupTestGyms(); await db.end(); });

const auth = (g: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': g });

function drawnText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    try { out.push(inflateSync(pdf.subarray(start, end)).toString('latin1')); } catch { /* not flate */ }
  }
  return out.join('\n').replace(/<([0-9A-F]+)>/g, (_, h) => Buffer.from(h, 'hex').toString('latin1'));
}

async function product(gymId: string, name: string, translations: Record<string, string>): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, is_system)
     VALUES (?, ?, 'fee', 10, 'EUR', 'once', 'active', 0)`, [gymId, name]);
  for (const [locale, n] of Object.entries(translations)) {
    await db.query('INSERT INTO product_translations (product_id, locale, name) VALUES (?, ?, ?)', [insertId, locale, n]);
  }
  return Number(insertId);
}

/** A paid event of a member in `locale`: a Membership Fee line and two Product lines. */
async function makeEvent(gymId: string, locale: string | null): Promise<number> {
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const { insertId: memberId } = await db.query(
    `INSERT INTO members (gym_id, name, email, preferred_locale) VALUES (?, 'Doc Member', ?, ?)`,
    [gymId, `doc-${tag}@test.com`, locale]);
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status) VALUES (?, ?, 'active', 'staff_only')`,
    [gymId, `Plan-${tag}`]);
  const { insertId: umId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
     VALUES (?, ?, ?, 'active', '2020-01-01', '30.00')`, [gymId, memberId, planId]);
  const setId = await ensureTestProductSet(gymId, memberId, umId);
  // The plan snapshot the set links froze its names (#3985): English and Spanish.
  const { rows: snaps } = await db.query<{ id: number }>(
    'SELECT plan_snapshot_id AS id FROM product_set_plan_snapshots WHERE product_set_id = ? ORDER BY id', [setId]);
  expect(snaps.length).toBeGreaterThan(0);
  await db.query("UPDATE plan_snapshots SET plan_name = 'Gold Plan' WHERE id = ?", [snaps[0].id]);
  await db.query(
    "INSERT INTO plan_snapshot_translations (plan_snapshot_id, locale, gym_id, name) VALUES (?, 'es', ?, 'Plan Oro')",
    [snaps[0].id, gymId]);
  const locker = await product(gymId, 'Locker', { es: 'Taquilla', ca: 'Armari' });
  const towel = await product(gymId, 'Towel', { ca: 'Tovallola' });
  const { rows: ct } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee'");
  const { insertId: eventId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, product_set_id, event_type, charge_type_id, source, actor_user_id, amount)
     VALUES (?, ?, ?, 'payment_recorded', ?, 'system', NULL, '50.00')`, [gymId, memberId, setId, ct[0].id]);
  for (const [kind, productId, name, amount] of [
    ['membership_fee', null, 'Gold Plan', '30.00'], ['product', locker, 'Locker', '10.00'], ['product', towel, 'Towel', '10.00'],
  ] as const) {
    await db.query(
      `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, product_id, item_name, quantity, amount)
       VALUES (?, ?, ?, ?, ?, 1, ?)`, [gymId, eventId, kind, productId, name, amount]);
  }
  await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, currency, status, method, source, completed_at)
     VALUES (?, ?, ?, '50.00', 'EUR', 'completed', 'cash', 'billing_run', UTC_TIMESTAMP())`, [gymId, memberId, eventId]);
  return Number(eventId);
}

let gymId = '';
beforeAll(async () => {
  gymId = await createTestGym('Doc Line Names');
  await createTestMembership(gymId, 'admin');
});

const names = async (eventId: number, locale: string | null) =>
  (await loadInvoiceFigures(db, gymId, eventId, 50, 'Membership', locale)).lines.map((l) => l.name);

describe('#4176 — line names in the document language', () => {
  it('uses each translation that exists and falls back to English per line', async () => {
    const ev = await makeEvent(gymId, 'es');
    expect(await names(ev, 'es')).toEqual(['Plan Oro', 'Taquilla', 'Towel']);
    expect(await names(ev, 'ca')).toEqual(['Gold Plan', 'Armari', 'Tovallola']);
    expect(await names(ev, 'en')).toEqual(['Gold Plan', 'Locker', 'Towel']);
    // No language asked (the VERI*FACTU callers): the names the lines were written with.
    expect(await names(ev, null)).toEqual(['Gold Plan', 'Locker', 'Towel']);
  });

  it('names the lines of a Receipt in the member language', async () => {
    const ev = await makeEvent(gymId, 'es');
    stored.clear();
    const pdf = await receiptPdf({
      gymId, eventId: ev, receiptNumber: 'T-2026-0001', issuedAt: new Date(), memberName: 'Doc Member',
      chargeTypeCode: 'membership_fee', amount: 50,
    });
    const text = drawnText(pdf);
    expect(text).toContain('Plan Oro');
    expect(text).toContain('Taquilla');
    expect(text).toContain('Towel');
    expect(text).not.toContain('Locker');
  });

  for (const type of ['simplified', 'full'] as const) {
    it(`names the lines of a ${type} invoice in the member language`, async () => {
      const ev = await makeEvent(gymId, 'ca');
      const body = type === 'full'
        ? { invoice_type: 'full', customer_name: 'ACME SL', customer_tax_id: 'B12345678', customer_address: 'Calle 1' }
        : { invoice_type: 'simplified' };
      const res = await request.post(`/payments/billing-events/${ev}/invoices`).set(auth(gymId)).send(body);
      expect(res.status).toBeLessThan(300);
      const { rows } = await db.query<any>(
        `SELECT ${type}_paid_pdf_key AS paid, ${type}_not_paid_pdf_key AS not_paid
           FROM invoices WHERE billing_event_id = ? AND gym_id = ? AND invoice_type = ?`, [ev, gymId, type]);
      const key = rows[0].paid ?? rows[0].not_paid;
      const text = drawnText(stored.get(key)!);
      expect(text).toContain('Gold Plan'); // no Catalan name: English
      expect(text).toContain('Armari');
      expect(text).toContain('Tovallola');
    });
  }
});
