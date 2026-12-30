// #4865 — a failed cart confirmation names the stage that failed and logs the original error.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import mysql from 'mysql2/promise';
import supertest from 'supertest';

const output = vi.hoisted(() => ({ lines: [] as string[] }));
// Only where the lines go is replaced: the logger is pino with the real redaction.
vi.mock('../lib/logger', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../lib/logger')>();
  const { default: pino } = await import('pino');
  return { ...mod, logger: pino({ redact: mod.LOG_REDACT_PATHS }, { write: (line: string) => { output.lines.push(line); } }) };
});

let failProvider: Error | null = null;
vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => Object.assign(Object.create(mod.getPaymentProvider()), {
      createPaymentRequest: async (p: { orderId: string }) => {
        if (failProvider) throw failProvider;
        return { providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x' };
      },
      executeRecurring: async () => {
        if (failProvider) throw failProvider;
        return { success: true, providerRef: 'ref-1', providerStatus: 'SUCCEEDED' };
      },
    }),
  };
});

import { db } from '../infra/db';
import { ProviderHttpError } from '../domain/providerCallError';
import { settlePaymentRequest } from '../api/payment-settlement';
import { confirmationDiagnosticOf, confirmationRoute, confirmationStage, failureFields } from '../infra/cartConfirmation';
import { logger } from '../lib/logger';
import { withMemberPay } from './memberPay';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

const TRIGGER = 'test_4865_fail_scheduled_event';
const TODAY = new Date().toISOString().slice(0, 10);
let gymId: string;
let admin: mysql.Connection;
let seq = 0;
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const entries = () => output.lines.map((l) => JSON.parse(l));
const entry = (msg: string) => entries().filter((e) => e.msg === msg);

async function draft(withCard = false, price = 30): Promise<{ id: number; email: string }> {
  seq += 1;
  const email = `ccl-${Date.now()}-${seq}@test.com`;
  const { insertId: memberId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Log Member', email]);
  if (withCard) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_brand, card_last4)
       VALUES (?, ?, 'monei', 'stored-token-value', 'stored-sequence-value', 'visa', '4242')`, [gymId, memberId]);
  }
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit) VALUES (?, ?, 'active', 'public', '1')`,
    [gymId, `CCL-${Date.now()}-${seq}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, planId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const res = await auth(request.post('/product-sets')).send({ member_id: memberId, membership_plan_id: planId, starts_at: TODAY });
  expect(res.status).toBe(201);
  return { id: Number(res.body.id), email };
}
const statusOf = async (id: number) => (await db.query<any>('SELECT status FROM product_sets WHERE id = ?', [id])).rows[0].status;

/** The database refuses the obligations an activation generates, for this gym only. */
async function breakActivation() {
  await admin.query(
    `CREATE TRIGGER ${TRIGGER} BEFORE INSERT ON billing_events FOR EACH ROW
     BEGIN IF NEW.gym_id = ${admin.escape(gymId)} AND NEW.event_type = 'charge_created' THEN
       SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'simulated obligation failure'; END IF; END`);
}

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-webhook-secret';
  const [host, port] = process.env.CORDEL_FITNESS_DB_HOST!.split(':');
  // Triggers cannot be created through the pool's prepared statements.
  admin = await mysql.createConnection({
    host, port: Number(port ?? 3306), user: process.env.CORDEL_FITNESS_DB_USER,
    password: process.env.CORDEL_FITNESS_DB_PASSWORD, database: process.env.CORDEL_FITNESS_DB_NAME,
  });
  await admin.query(`DROP TRIGGER IF EXISTS ${TRIGGER}`);
  gymId = await createTestGym('Confirmation Logging Gym');
  await createTestMembership(gymId, 'admin');
});
beforeEach(() => { output.lines.length = 0; failProvider = null; });
afterEach(async () => { await admin.query(`DROP TRIGGER IF EXISTS ${TRIGGER}`); });
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await admin.end();
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('cart confirmation logging (#4865)', () => {
  it('names the activation stage that failed and keeps the database error, telling staff only codes and the request id', async () => {
    const { id } = await draft();
    await breakActivation();
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'cash' });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: 'Internal server error',
      diagnostic: { stage: 'generate_billing_events', reason: 'data_not_saved', request_id: expect.stringMatching(/^[0-9a-f-]{36}$/) },
    });
    expect(await statusOf(id)).toBe('in_cart');
    const [failed, ...more] = entry('Cart confirmation failed');
    expect(more).toEqual([]);
    expect(failed).toMatchObject({
      flow: 'save_and_pay_with_method', gymId, productSetId: id, stage: 'generate_billing_events',
      stagePath: 'confirm_cart > activate_product_set > generate_billing_events',
      error: { message: 'simulated obligation failure', code: 'ER_SIGNAL_EXCEPTION', sqlState: '45000' },
    });
    expect(failed.requestId).toBe(res.body.diagnostic.request_id);
    expect(failed.error.stack).toContain('simulated obligation failure');
    expect(failed.completedStages.map((s: any) => s.stage)).toContain('write_initial_billing_event');
  });

  it('a free activation that fails tells staff the step too', async () => {
    const { id } = await draft(false, 0);
    // A free cart owes nothing, so the step that cannot be saved is the version turning active.
    await admin.query(
      `CREATE TRIGGER ${TRIGGER} BEFORE UPDATE ON product_sets FOR EACH ROW
       BEGIN IF NEW.gym_id = ${admin.escape(gymId)} AND NEW.status = 'active' THEN
         SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'simulated status failure'; END IF; END`);
    const res = await auth(request.post(`/product-sets/${id}/activate`)).send({});
    expect(res.status).toBe(500);
    expect(res.body.diagnostic).toMatchObject({ stage: 'move_to_active', reason: 'data_not_saved' });
    expect(JSON.stringify(res.body)).not.toContain('simulated');
  });

  it('a member is told nothing about the step that failed', async () => {
    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { id: 'req-1', tenantCtx: { gymId, roles: [req.headers['x-role']], isSuperadmin: false } });
      next();
    });
    app.post('/pay', confirmationRoute('member_pay', () => confirmationStage('confirm_cart', async () => { throw new Error('inside'); })));
    app.use((err: any, _req: any, res: any, _next: any) => res.status(500).json(confirmationDiagnosticOf(err)));
    expect((await supertest(app).post('/pay').set('x-role', 'member')).body).toEqual({});
    expect((await supertest(app).post('/pay').set('x-role', 'admin')).body)
      .toEqual({ diagnostic: { stage: 'confirm_cart', reason: null, request_id: 'req-1' } });
  });

  it('logs one line with the stages of a confirmation that worked', async () => {
    const { id } = await draft();
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'cash' });
    expect(res.status).toBe(201);
    expect(entry('Cart confirmation failed')).toEqual([]);
    const [done] = entry('Cart confirmation finished');
    expect(done).toMatchObject({ productSetId: id, statusCode: 201, billingEventId: res.body.billing_event_id });
    expect(done.stages.map((s: any) => s.stage)).toEqual(expect.arrayContaining(['price_initial_payment', 'activate_product_set', 'confirm_cart']));
  });

  it('a card charge that throws logs the original error without the card token', async () => {
    const { id } = await draft(true);
    failProvider = new ProviderHttpError('Monei', 502, '{"message":"upstream failed","echo":"stored-token-value","s":"stored-sequence-value"}');
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'monei' });
    expect(res.status).toBe(202);
    expect(res.body.outcome).toBe('unknown');
    const [line] = entry('save-and-pay: payment provider call failed (outcome unknown)');
    expect(line.error).toMatchObject({ type: 'ProviderHttpError', httpStatus: 502 });
    expect(line.error.message).toContain('upstream failed');
    expect(line.error.stack).toBeTruthy();
    expect(output.lines.join('')).not.toMatch(/stored-token-value|stored-sequence-value/);
  });

  it('a card charged whose activation fails logs the stage and the database error, and stays unknown', async () => {
    const { id } = await draft(true);
    await breakActivation();
    const res = await auth(request.post(`/product-sets/${id}/pay`)).send({ method: 'monei' });
    expect(res.status).toBe(202);
    expect(res.body.outcome).toBe('unknown');
    const [line] = entry('save-and-pay: recording the provider answer failed');
    expect(line).toMatchObject({
      productSetId: id, billingEventId: res.body.billing_event_id,
      stagePath: 'record_provider_answer > activate_product_set > generate_billing_events',
      error: { message: 'simulated obligation failure', sqlState: '45000' },
    });
  });

  it('the hosted checkout names the provider call, and the settled payment the activation stage', async () => {
    const { id, email } = await draft();
    const sent = await auth(request.post(`/product-sets/${id}/save-and-pay`)).send({});
    expect(sent.status).toBe(201);

    failProvider = new Error(`Monei API error 500: refused for ${email}`);
    const refused = await withMemberPay({ status: 201, body: { ...sent.body } } as any).then(() => null, (e) => e);
    expect(refused).toBe(failProvider); // the same error object: nothing wraps it on its way out
    expect(failureFields(refused)).toMatchObject({ stage: 'create_provider_payment', productSetId: id });
    expect(JSON.stringify(failureFields(refused))).not.toContain(email);

    failProvider = null;
    const paid = await withMemberPay({ status: 201, body: { ...sent.body } } as any);
    const { rows } = await db.query<any>('SELECT provider_order FROM payment_requests WHERE id = ?', [paid.body.payment_request_id]);
    await breakActivation();
    const err = await settlePaymentRequest(
      { orderId: rows[0].provider_order, status: 'completed', providerRef: 'ref-2', providerStatus: 'SUCCEEDED' } as any,
      { via: 'webhook', log: logger }).then(() => null, (e) => e);
    expect(failureFields(err)).toMatchObject({
      gymId, productSetId: id, orderId: rows[0].provider_order,
      stagePath: 'settle_payment > activate_product_set > generate_billing_events',
      error: { message: 'simulated obligation failure' },
    });
  });
});

describe('db.transaction() (#4865)', () => {
  it('throws the original error when the lost connection cannot roll back, and the pool recovers', async () => {
    const err = await db.transaction(async (tx) => { await tx.query('KILL CONNECTION_ID()'); }).then(() => null, (e: any) => e);
    expect(err?.code).toBe('ER_QUERY_INTERRUPTED');
    expect((await db.query<any>('SELECT 1 AS ok')).rows[0].ok).toBe(1);
  });
});
