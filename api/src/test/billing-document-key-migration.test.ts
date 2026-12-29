// #4830 — billing PDFs: the number series, the object keys, the renames a refund
// causes and the one-off migration of the old names. Real Express + MySQL; only
// the bucket is replaced, at the S3 client, so the private storage module itself
// (never overwrite, compare before delete) runs for real.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  bucket: new Map<string, Buffer>(),
  /** Throws for a command, to stop a run at that step. */
  fail: null as null | ((op: string, key: string) => boolean),
}));
vi.mock('@aws-sdk/client-s3', () => {
  const command = (op: string) => class { op = op; constructor(public input: any) {} };
  class S3Client {
    async send(c: any) {
      const { Key, Body, Prefix } = c.input;
      if (h.fail?.(c.op, Key ?? Prefix)) throw new Error(`bucket failure: ${c.op}`);
      const missing = () => Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
      switch (c.op) {
        case 'head': if (!h.bucket.has(Key)) throw missing(); return {};
        case 'get': {
          const body = h.bucket.get(Key);
          if (!body) throw missing();
          return { Body: { transformToByteArray: async () => body }, ContentType: 'application/pdf' };
        }
        case 'put': h.bucket.set(Key, Buffer.from(Body)); return {};
        case 'delete': h.bucket.delete(Key); return {};
        case 'list': return { Contents: [...h.bucket.keys()].filter((k) => k.startsWith(Prefix)).map((k) => ({ Key: k })) };
        default: throw new Error(`unexpected ${c.op}`);
      }
    }
  }
  return {
    S3Client, HeadObjectCommand: command('head'), GetObjectCommand: command('get'), PutObjectCommand: command('put'),
    DeleteObjectCommand: command('delete'), ListObjectsV2Command: command('list'), CopyObjectCommand: command('copy'),
  };
});

import { db } from '../infra/db';
import { migrateBillingDocumentKeys } from '../api/billing-document-key-migration';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request, ensureTestProductSet,
} from './helpers';

const PRIVATE_ENV = ['ENDPOINT', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'].map((k) => `CLOUDFLARE_R2_PRIVATE_${k}`);
const savedEnv = new Map(PRIVATE_ENV.map((k) => [k, process.env[k]]));
const YEAR = new Date().getUTCFullYear();
let ctId = 0;
let gymId = '';

beforeAll(async () => {
  for (const k of PRIVATE_ENV) process.env[k] = 'https://private.test';
  ctId = (await db.query<any>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1")).rows[0].id;
});
beforeEach(async () => {
  h.bucket.clear(); h.fail = null;
  gymId = await createTestGym('Document Keys Gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  for (const [k, v] of savedEnv) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await cleanupTestGyms();
  await db.end();
});

const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const files = () => [...h.bucket.keys()].map((k) => k.split('/').slice(2).join('/')).sort();
const folder = () => `gyms/${gymId}-DocumentKeysGym`;
const row = async (table: string, id: number) => (await db.query<any>(`SELECT * FROM ${table} WHERE id = ?`, [id])).rows[0];
const body = async (path: string) => {
  const res = await auth(request.get(path)).buffer(true).parse((r: any, cb: any) => {
    const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  expect(res.status).toBe(200);
  return res.body as Buffer;
};

/** A cash-paid Billing Event of 40.00. */
async function paidEvent(): Promise<number> {
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Keys Member', `keys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, attempt_count)
     VALUES (?, ?, ?, 'payment_recorded', '40.00', ?, 'system', 1)`,
    [gymId, await ensureTestProductSet(gymId, memberId), memberId, ctId]);
  await db.query(
    `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, item_name, quantity, amount)
     VALUES (?, ?, 'product', 'Membership fee', 1, '40.00')`, [gymId, insertId]);
  await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider,
        provider_order, source, attempt, method, payment_method_name, created_at, completed_at)
     VALUES (?, ?, '40.00', 'EUR', ?, ?, 'completed', 'manual', UUID(), 'manual', 1, 'cash', 'Cash', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
    [gymId, memberId, ctId, insertId]);
  return insertId as number;
}
const issue = async (eventId: number, type: 'simplified' | 'full' = 'simplified') => {
  const res = await auth(request.post(`/payments/billing-events/${eventId}/invoices`)).send({
    invoice_type: type, customer_name: 'Ana', customer_tax_id: '12345678Z', customer_address: 'Carrer 1',
  });
  expect(res.status).toBe(201);
  return res.body as { id: number; fiscal_number: string };
};
const refund = async (eventId: number, amount: string) =>
  expect((await auth(request.post(`/payments/billing-events/${eventId}/refund`)).send({ kind: 'adhoc', amount })).status).toBe(201);
const receipt = async (eventId: number) =>
  expect((await auth(request.post(`/payments/${eventId}/receipt`))).status).toBeLessThan(300);

describe('new documents', () => {
  it('numbers each type in its own series and names every file after it, through two partial refunds', async () => {
    const simplified = await paidEvent();
    const s = await issue(simplified);
    await receipt(simplified);
    expect(files()).toEqual([`invoices/S-${YEAR}-0001-simplified-paid.pdf`, `receipts/R-${YEAR}-0001-receipt.pdf`]);
    const invoicePdf = await body(`/payments/invoices/${s.id}/pdf`);
    const receiptPdf = await body(`/payments/${simplified}/receipt`);

    await refund(simplified, '15.00');
    expect(files()).toEqual([
      `invoices/S-${YEAR}-0001-simplified-partial-refund.pdf`,
      `invoices/SR-${YEAR}-0001-rectifying-simplified-invoice.pdf`,
      `receipts/R-${YEAR}-0001-receipt-partial-refund.pdf`,
    ]);
    await refund(simplified, '25.00');
    const { rows: rr } = await db.query<any>('SELECT * FROM refund_receipts WHERE billing_event_id = ? ORDER BY id', [simplified]);
    expect(rr.map((r: any) => r.receipt_number)).toEqual([`RR-${YEAR}-0001`, `RR-${YEAR}-0002`]);
    for (const r of rr) await body(`/payments/refund-receipts/${r.id}`);
    expect(files()).toEqual([
      `invoices/S-${YEAR}-0001-simplified-refunded.pdf`,
      `invoices/SR-${YEAR}-0001-rectifying-simplified-invoice.pdf`,
      `invoices/SR-${YEAR}-0002-rectifying-simplified-invoice.pdf`,
      `receipts/R-${YEAR}-0001-receipt-refunded.pdf`,
      `receipts/RR-${YEAR}-0001-refund-receipt.pdf`,
      `receipts/RR-${YEAR}-0002-refund-receipt.pdf`,
    ]);
    // The documents themselves did not change.
    expect((await body(`/payments/invoices/${s.id}/pdf`)).equals(invoicePdf)).toBe(true);
    expect((await body(`/payments/${simplified}/receipt`)).equals(receiptPdf)).toBe(true);

    // A full invoice and its rectification start their own series at 1.
    const full = await paidEvent();
    const f = await issue(full, 'full');
    await refund(full, '40.00');
    const { rows } = await db.query<any>(
      'SELECT fiscal_number, series, document_type, related_invoice_id FROM invoices WHERE gym_id = ? ORDER BY id', [gymId]);
    expect(rows).toEqual([
      { fiscal_number: `S-${YEAR}-0001`, series: 'S', document_type: 'simplified_invoice', related_invoice_id: null },
      { fiscal_number: `SR-${YEAR}-0001`, series: 'SR', document_type: 'rectifying_simplified_invoice', related_invoice_id: s.id },
      { fiscal_number: `SR-${YEAR}-0002`, series: 'SR', document_type: 'rectifying_simplified_invoice', related_invoice_id: s.id },
      { fiscal_number: `F-${YEAR}-0001`, series: 'F', document_type: 'full_invoice', related_invoice_id: null },
      { fiscal_number: `FR-${YEAR}-0001`, series: 'FR', document_type: 'rectifying_full_invoice', related_invoice_id: f.id },
    ]);
  });

  it('carries on after existing numbers, keeps them, and never spends one twice', async () => {
    const old = await issue(await paidEvent());
    await db.query('UPDATE invoices SET fiscal_number = ? WHERE id = ?', [`S-${YEAR}-0041`, old.id]);
    // An R- rectification issued before the SR/FR series.
    const rect = await auth(request.post(`/payments/invoices/${old.id}/rectify`)).send({ reason: 'x' });
    await db.query('UPDATE invoices SET fiscal_number = ? WHERE id = ?', [`R-${YEAR}-0009`, rect.body.id]);
    await db.query('DELETE FROM invoice_sequences WHERE gym_id = ?', [gymId]);
    await db.query('INSERT INTO receipt_sequences (gym_id, year, last_seq) VALUES (?, ?, 6)', [gymId, YEAR]);

    const next = await issue(await paidEvent());
    expect(next.fiscal_number).toBe(`S-${YEAR}-0042`);
    const sr = await auth(request.post(`/payments/invoices/${next.id}/rectify`)).send({ reason: 'y' });
    expect(sr.body.fiscal_number).toBe(`SR-${YEAR}-0001`);
    const eventId = await paidEvent();
    await receipt(eventId);
    expect((await row('billing_events', eventId)).receipt_number).toBe(`R-${YEAR}-0007`);
    expect((await row('invoices', rect.body.id)).fiscal_number).toBe(`R-${YEAR}-0009`);

    // A number whose invoice is gone is not handed out again.
    await db.query('DELETE FROM invoices WHERE id = ?', [sr.body.id]);
    await db.query('DELETE FROM invoices WHERE id = ?', [next.id]);
    expect((await issue(await paidEvent())).fiscal_number).toBe(`S-${YEAR}-0043`);
  });

  it('keeps the refund and a readable document when the rename fails', async () => {
    const eventId = await paidEvent();
    const inv = await issue(eventId);
    h.fail = (op, key) => op === 'put' && key.includes('-refunded');
    await refund(eventId, '40.00');
    expect((await row('invoices', inv.id)).simplified_paid_pdf_key).toMatch(/-simplified-paid\.pdf$/);
    await body(`/payments/invoices/${inv.id}/pdf`);
    h.fail = null;
    const report = await migrateBillingDocumentKeys({ execute: true, gymId });
    expect(report.failed).toEqual([]);
    expect((await row('invoices', inv.id)).simplified_paid_pdf_key).toMatch(/-simplified-refunded\.pdf$/);
  });
});

describe('migration of the old names', () => {
  interface Legacy { invoice: number; rect: number; event: number; refundReceipt: number; pdfs: Buffer[] }

  /** A partly refunded event whose four PDFs have the numbers and names used before #4830. */
  async function legacy(): Promise<Legacy> {
    const event = await paidEvent();
    const inv = await issue(event);
    await receipt(event);
    await refund(event, '10.00');
    const rect = (await db.query<any>('SELECT id FROM invoices WHERE related_invoice_id = ?', [inv.id])).rows[0].id;
    const rr = (await db.query<any>('SELECT id FROM refund_receipts WHERE billing_event_id = ?', [event])).rows[0].id;
    await body(`/payments/refund-receipts/${rr}`);
    await db.query("UPDATE invoices SET fiscal_number = ? WHERE id = ?", [`R-${YEAR}-0001`, rect]);
    await db.query("UPDATE refund_receipts SET receipt_number = ? WHERE id = ?", [`R-${YEAR}-0001`, rr]);
    await db.query("UPDATE billing_events SET receipt_number = ? WHERE id = ?", [`${YEAR}-0001`, event]);
    const rename = async (table: string, column: string, where: string, id: number, file: string) => {
      const { rows } = await db.query<any>(`SELECT ${column} AS k FROM ${table} WHERE ${where} = ?`, [id]);
      const to = `${folder()}/${file}`;
      h.bucket.set(to, h.bucket.get(rows[0].k)!); h.bucket.delete(rows[0].k);
      await db.query(`UPDATE ${table} SET ${column} = ? WHERE ${where} = ?`, [to, id]);
    };
    await rename('invoices', 'simplified_paid_pdf_key', 'id', inv.id, `invoices/${inv.id}-simplified-paid.pdf`);
    await rename('invoices', 'simplified_not_paid_pdf_key', 'id', rect, `invoices/${rect}-simplified-not-paid.pdf`);
    await rename('receipt_documents', 'pdf_key', 'billing_event_id', event, `receipts/${event}.pdf`);
    await rename('refund_receipts', 'pdf_key', 'id', rr, `refund_receipts/${rr}.pdf`);
    const l = { invoice: inv.id, rect, event, refundReceipt: rr, pdfs: [] as Buffer[] };
    l.pdfs = await downloads(l);
    return l;
  }
  const downloads = async (l: Omit<Legacy, 'pdfs'>) => [
    await body(`/payments/invoices/${l.invoice}/pdf`), await body(`/payments/invoices/${l.rect}/pdf`),
    await body(`/payments/${l.event}/receipt`), await body(`/payments/refund-receipts/${l.refundReceipt}`),
  ];
  const expectSame = async (l: Legacy) => (await downloads(l)).forEach((pdf, i) => expect(pdf.equals(l.pdfs[i])).toBe(true));
  const MIGRATED = [
    `invoices/R-${YEAR}-0001-rectifying-simplified-invoice.pdf`,
    `invoices/S-${YEAR}-0001-simplified-partial-refund.pdf`,
    `receipts/${YEAR}-0001-receipt-partial-refund.pdf`,
    `receipts/R-${YEAR}-0001-refund-receipt.pdf`,
  ];

  it('a dry run changes nothing; a run renames every PDF once, keeping numbers and contents', async () => {
    const l = await legacy();
    const before = files();
    expect(await migrateBillingDocumentKeys({ execute: false, gymId })).toMatchObject({ documents: 4, planned: 4, moved: 0, ambiguous: [] });
    expect(files()).toEqual(before);

    const report = await migrateBillingDocumentKeys({ execute: true, gymId });
    expect(report).toMatchObject({ planned: 4, moved: 4, failed: [], ambiguous: [], remainingInRefundReceipts: [] });
    expect(files()).toEqual(MIGRATED);
    expect((await row('invoices', l.rect)).fiscal_number).toBe(`R-${YEAR}-0001`);
    await expectSame(l);

    expect(await migrateBillingDocumentKeys({ execute: true, gymId })).toMatchObject({ planned: 0, moved: 0, unchanged: 4, oldCopies: 0 });
    expect(files()).toEqual(MIGRATED);
  });

  it.each(['put', 'head', 'get', 'delete'])('stopped at any %s, keeps every document readable and finishes when run again', async (op) => {
    const l = await legacy();
    for (const nth of [1, 2, 4, 7]) {
      let n = 0;
      h.fail = (o) => o === op && ++n >= nth;
      await migrateBillingDocumentKeys({ execute: true, gymId });
      h.fail = null;
      await expectSame(l);
    }
    expect(await migrateBillingDocumentKeys({ execute: true, gymId })).toMatchObject({ failed: [], ambiguous: [], remainingInRefundReceipts: [] });
    expect(files()).toEqual(MIGRATED);
    await expectSame(l);
  });

  it('points the record back when the moved document cannot be read through it', async () => {
    const l = await legacy();
    let reads = 0;
    h.fail = (op, key) => op === 'get' && key.endsWith('-refund-receipt.pdf') && ++reads === 2;
    const report = await migrateBillingDocumentKeys({ execute: true, gymId });
    h.fail = null;
    expect(report.failed).toHaveLength(1);
    expect((await row('refund_receipts', l.refundReceipt)).pdf_key).toContain('/refund_receipts/');
    await expectSame(l);
  });

  it('does not overwrite or delete a different document already at the new name', async () => {
    const l = await legacy();
    const taken = `${folder()}/receipts/R-${YEAR}-0001-refund-receipt.pdf`;
    h.bucket.set(taken, Buffer.from('another document'));
    const report = await migrateBillingDocumentKeys({ execute: true, gymId });
    expect(report.failed.map((f) => f.key)).toEqual([`${folder()}/refund_receipts/${l.refundReceipt}.pdf`]);
    expect(report.ambiguous.map((a) => a.key)).toEqual([taken]);
    expect(report.remainingInRefundReceipts).toHaveLength(1);
    expect(h.bucket.get(taken)!.toString()).toBe('another document');
    await expectSame(l);
  });

  it('adopts a PDF its record does not name, and reports what no record explains', async () => {
    const l = await legacy();
    await db.query('UPDATE refund_receipts SET pdf_key = NULL WHERE id = ?', [l.refundReceipt]);
    await db.query('DELETE FROM receipt_documents WHERE billing_event_id = ?', [l.event]);
    const unknown = [`${folder()}/refund_receipts/999999999.pdf`, `${folder()}/invoices/scan.pdf`];
    for (const k of unknown) h.bucket.set(k, Buffer.from('?'));
    const other = `gyms/${gymId}-DocumentKeysGym/compliance/credentials/x.bin`;
    h.bucket.set(other, Buffer.from('secret'));

    const report = await migrateBillingDocumentKeys({ execute: true, gymId });
    expect(report).toMatchObject({ adopted: 2, failed: [], remainingInRefundReceipts: [unknown[0]] });
    expect(report.ambiguous.map((a) => a.key).sort()).toEqual([...unknown].sort());
    for (const k of [...unknown, other]) expect(h.bucket.has(k)).toBe(true);
    await expectSame(l);
  });

  it('reports a record without a usable number and leaves its PDF alone', async () => {
    const l = await legacy();
    await db.query("UPDATE refund_receipts SET receipt_number = 'R/1' WHERE id = ?", [l.refundReceipt]);
    const report = await migrateBillingDocumentKeys({ execute: true, gymId });
    expect(report.ambiguous.map((a) => a.key)).toContain(`${folder()}/refund_receipts/${l.refundReceipt}.pdf`);
    expect(report.moved).toBe(3);
  });
});
