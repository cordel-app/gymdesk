import crypto from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyAndParseWebhook } from '../payments/providers/monei/webhook';

afterEach(() => {
  delete process.env.PAYMENT_PROVIDER;
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
});

describe('getPaymentProvider()', () => {
  // The factory caches its provider at module level: reset the module registry
  // so each test reads the env vars afresh.
  beforeEach(() => {
    vi.resetModules();
  });

  it('returns a MoneiProvider when PAYMENT_PROVIDER=monei', async () => {
    process.env.PAYMENT_PROVIDER = 'monei';
    process.env.MONEI_API_KEY = 'test-key';
    process.env.MONEI_WEBHOOK_SECRET = 'test-secret';

    const { getPaymentProvider } = await import('../payments/index');
    const { MoneiProvider } = await import('../payments/providers/monei');
    expect(getPaymentProvider()).toBeInstanceOf(MoneiProvider);
  });

  it('throws a descriptive error for unknown provider', async () => {
    process.env.PAYMENT_PROVIDER = 'stripe';
    process.env.MONEI_API_KEY = 'test-key';
    process.env.MONEI_WEBHOOK_SECRET = 'test-secret';

    const { getPaymentProvider } = await import('../payments/index');
    expect(() => getPaymentProvider()).toThrow('Unknown payment provider: "stripe"');
  });
});

describe('verifyAndParseWebhook()', () => {
  const secret = 'test-webhook-secret';

  function buildSignedHeaders(body: Buffer, timestamp = '1700000000'): Record<string, string> {
    const signedPayload = `${timestamp}.${body.toString('utf8')}`;
    const sig = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');
    return { 'monei-signature': `t=${timestamp},v1=${sig}` };
  }

  const validBody: Record<string, unknown> = {
    id: 'evt_abc123',
    type: 'charge.succeeded',
    objectType: 'charge',
    objectId: 'pay_abc123',
    accountId: 'acc_merchant1',
    livemode: false,
    createdAt: 1700000000,
    object: {
      id: 'pay_abc123',
      orderId: 'ord-001',
      status: 'SUCCEEDED',
      paymentToken: 'tok_xyz',
      sequenceId: 'seq_001',
      paymentMethod: { card: { last4: '4242', brand: 'VISA' } },
    },
  };

  it('parses a valid webhook payload', () => {
    const raw = Buffer.from(JSON.stringify(validBody));
    const headers = buildSignedHeaders(raw);

    const payload = verifyAndParseWebhook(headers, raw, secret);

    expect(payload.orderId).toBe('ord-001');
    expect(payload.status).toBe('completed');
    expect(payload.providerRef).toBe('pay_abc123');
    expect(payload.paymentToken).toBe('tok_xyz');
    expect(payload.sequenceId).toBe('seq_001');
    expect(payload.cardLast4).toBe('4242');
    expect(payload.cardBrand).toBe('VISA');
  });

  it('throws immediately on tampered signature — no payload fields accessed', () => {
    const raw = Buffer.from(JSON.stringify(validBody));
    const headers = { 'monei-signature': 't=1700000000,v1=deadbeef00000000000000000000000000000000000000000000000000000000' };

    expect(() => verifyAndParseWebhook(headers, raw, secret)).toThrow('Invalid webhook signature');
  });

  it('throws when MONEI-SIGNATURE header is absent', () => {
    const raw = Buffer.from(JSON.stringify(validBody));
    expect(() => verifyAndParseWebhook({}, raw, secret)).toThrow('Missing MONEI-SIGNATURE header');
  });

  it('throws when signature header is malformed', () => {
    const raw = Buffer.from(JSON.stringify(validBody));
    expect(() => verifyAndParseWebhook({ 'monei-signature': 'garbage' }, raw, secret)).toThrow(
      'Malformed MONEI-SIGNATURE header'
    );
  });

  it('maps MONEI status codes to PaymentStatus', () => {
    const statuses: Record<string, string> = {
      SUCCEEDED: 'completed',
      FAILED: 'failed',
      EXPIRED: 'expired',
      PENDING: 'pending',
      PENDING_PROCESSING: 'pending',
      AUTHORIZED: 'pending',
      CANCELED: 'failed',
    };

    for (const [moneiStatus, expected] of Object.entries(statuses)) {
      const body = {
        ...validBody,
        object: { ...(validBody.object as object), status: moneiStatus },
      };
      const raw = Buffer.from(JSON.stringify(body));
      const headers = buildSignedHeaders(raw);
      const payload = verifyAndParseWebhook(headers, raw, secret);
      expect(payload.status).toBe(expected);
    }
  });

  // #4694 — MONEI's code and message come on every outcome, each on its own.
  it.each([
    ['FAILED', { statusCode: 'E202', statusMessage: 'Transacción rechazada por el banco emisor' }, 'E202', 'Transacción rechazada por el banco emisor'],
    ['SUCCEEDED', { statusCode: 'E000', statusMessage: 'Transaction approved' }, 'E000', 'Transaction approved'],
    ['AUTHORIZED', { statusMessage: 'Transaction approved' }, null, 'Transaction approved'],
    ['FAILED', { statusCode: 'E202' }, 'E202', null],
    ['SUCCEEDED', {}, null, null],
  ])('reads the response code and message of a %s payment (%j)', (status, extra, code, message) => {
    const object = { id: 'pay_r', orderId: 'ord-r', status, ...extra };
    const envelope = Buffer.from(JSON.stringify({ ...validBody, object }));
    const bare = Buffer.from(JSON.stringify(object));
    for (const raw of [envelope, bare]) {
      expect(verifyAndParseWebhook(buildSignedHeaders(raw), raw, secret))
        .toMatchObject({ providerStatus: status, responseCode: code, responseMessage: message });
    }
  });

  it('returns null for optional fields absent from payload', () => {
    const sparse = {
      ...validBody,
      object: { id: 'pay_no_token', orderId: 'ord-002', status: 'FAILED' },
    };
    const raw = Buffer.from(JSON.stringify(sparse));
    const headers = buildSignedHeaders(raw);

    const payload = verifyAndParseWebhook(headers, raw, secret);

    expect(payload.paymentToken).toBeNull();
    expect(payload.sequenceId).toBeNull();
    expect(payload.cardLast4).toBeNull();
    expect(payload.cardBrand).toBeNull();
  });

  it('ignores non-charge object types instead of throwing on missing fields', () => {
    const accountEvent = {
      ...validBody,
      type: 'account.updated',
      objectType: 'account',
      object: { id: 'acc_merchant1', status: 'active' },
    };
    const raw = Buffer.from(JSON.stringify(accountEvent));
    const headers = buildSignedHeaders(raw);

    const payload = verifyAndParseWebhook(headers, raw, secret);

    expect(payload.orderId).toBe('');
  });
});

// A payment's own callbackUrl receives the bare Payment object, signed with the
// API key (docs.monei.com/guides/webhooks). The parser read only the account
// webhook's envelope and verified only with MONEI_WEBHOOK_SECRET, so on dev a
// Monei test payment — approved or failed — left its request `pending`.
describe('verifyAndParseWebhook() — the payment callback', () => {
  const apiKey = 'pk_test_api_key';
  const webhookSecret = 'whsec_other';

  function sign(body: Buffer, key: string, timestamp = '1700000000'): Record<string, string> {
    const sig = crypto.createHmac('sha256', key).update(`${timestamp}.${body.toString('utf8')}`).digest('hex');
    return { 'monei-signature': `t=${timestamp},v1=${sig}` };
  }

  const barePayment = {
    id: 'pay_cb_1',
    orderId: 'ord-cb-1',
    status: 'SUCCEEDED',
    amount: 100,
    currency: 'EUR',
    paymentToken: 'tok_cb',
    sequenceId: 'seq_cb',
    paymentMethod: { card: { last4: '4406', brand: 'visa' } },
  };

  it('settles a bare Payment signed with the API key', () => {
    const raw = Buffer.from(JSON.stringify(barePayment));
    const payload = verifyAndParseWebhook(sign(raw, apiKey), raw, [apiKey, webhookSecret]);
    expect(payload.orderId).toBe('ord-cb-1');
    expect(payload.status).toBe('completed');
    expect(payload.providerRef).toBe('pay_cb_1');
    expect(payload.paymentToken).toBe('tok_cb');
    expect(payload.providerStatus).toBe('SUCCEEDED');
  });

  it('reads a failed 3D Secure callback as failed', () => {
    const raw = Buffer.from(JSON.stringify({ ...barePayment, status: 'FAILED', paymentToken: undefined }));
    const payload = verifyAndParseWebhook(sign(raw, apiKey), raw, [apiKey, webhookSecret]);
    expect(payload.orderId).toBe('ord-cb-1');
    expect(payload.status).toBe('failed');
  });

  it('still accepts an account webhook signed with the webhook secret', () => {
    const envelope = { id: 'evt_1', type: 'charge.succeeded', objectType: 'charge', object: barePayment };
    const raw = Buffer.from(JSON.stringify(envelope));
    const payload = verifyAndParseWebhook(sign(raw, webhookSecret), raw, [apiKey, webhookSecret]);
    expect(payload.orderId).toBe('ord-cb-1');
    expect(payload.status).toBe('completed');
  });

  it('refuses a callback signed with any other key', () => {
    const raw = Buffer.from(JSON.stringify(barePayment));
    expect(() => verifyAndParseWebhook(sign(raw, 'someone-else'), raw, [apiKey, webhookSecret])).toThrow(
      'Invalid webhook signature',
    );
  });

  it('refuses everything when no key is configured', () => {
    const raw = Buffer.from(JSON.stringify(barePayment));
    expect(() => verifyAndParseWebhook(sign(raw, ''), raw, ['', ''])).toThrow('Invalid webhook signature');
  });
});

describe('MoneiProvider.getPaymentStatus() (#2087)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the payment back with the API key and maps it as a callback would be', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: 'pay_123', orderId: 'order-1', status: 'SUCCEEDED', amount: 3000, currency: 'EUR',
      paymentToken: 'tok_1', sequenceId: 'seq_1', paymentMethod: { card: { last4: '4242', brand: 'visa' } },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { MoneiProvider } = await import('../payments/providers/monei');

    const payload = await new MoneiProvider('api-key', 'secret', 'acc_9').getPaymentStatus('pay_123');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.monei.com/v1/payments/pay_123');
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({ Authorization: 'api-key', 'MONEI-Account-ID': 'acc_9' });
    expect(payload).toMatchObject({
      orderId: 'order-1', status: 'completed', providerRef: 'pay_123', providerStatus: 'SUCCEEDED',
      paymentToken: 'tok_1', sequenceId: 'seq_1', cardLast4: '4242', cardBrand: 'visa',
    });
  });

  it('reads the response code and message back (#4694)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      id: 'pay_1', orderId: 'o', status: 'FAILED', statusCode: 'E202', statusMessage: 'Rejected by the issuer',
    }))));
    const { MoneiProvider } = await import('../payments/providers/monei');
    expect(await new MoneiProvider('k', 's').getPaymentStatus('pay_1'))
      .toMatchObject({ responseCode: 'E202', responseMessage: 'Rejected by the issuer' });
  });

  it('keeps an unrecognised status verbatim beside the internal mapping', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'pay_1', orderId: 'o', status: 'PENDING_PROCESSING' }))));
    const { MoneiProvider } = await import('../payments/providers/monei');
    const payload = await new MoneiProvider('k', 's').getPaymentStatus('pay_1');
    expect(payload.providerStatus).toBe('PENDING_PROCESSING');
  });

  it('throws when MONEI answers an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
    const { MoneiProvider } = await import('../payments/providers/monei');
    await expect(new MoneiProvider('k', 's').getPaymentStatus('pay_x')).rejects.toThrow(/404/);
  });
});

describe('MoneiProvider.executeRecurring() (#3727)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the Billing Event name as MONEI's payment description", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'pay_r', status: 'SUCCEEDED' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { MoneiProvider } = await import('../payments/providers/monei');
    await new MoneiProvider('k', 's').executeRecurring({
      orderId: 'o-1', amount: 3000, currency: 'EUR', paymentToken: 'tok', sequenceId: 'seq',
      description: 'Q Sport · January · 5 Services',
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.description).toBe('Q Sport · January · 5 Services');
    expect(body).not.toHaveProperty('descriptor');
  });
});

// #4140 — MONEI validates `sequence.type` in lowercase; `'RECURRING'` was answered HTTP 400.
describe('MoneiProvider.executeRecurring() request and errors (#4140)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const charge = { orderId: 'o-1', amount: 3000, currency: 'EUR', paymentToken: 'tok', sequenceId: 'seq-9' };

  it('serializes the sequence exactly as MONEI expects, lowercase type included', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'pay_r', status: 'SUCCEEDED' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { MoneiProvider } = await import('../payments/providers/monei');
    await new MoneiProvider('k', 's').executeRecurring(charge);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(init.body)).toContain('"sequence":{"type":"recurring","id":"seq-9"}');
    expect(JSON.parse(String(init.body))).toMatchObject({ paymentToken: 'tok', sequence: { type: 'recurring', id: 'seq-9' } });
  });

  it('reports the payment status MONEI returned on an HTTP 200', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'pay_r', status: 'PENDING' }), { status: 200 })));
    const { MoneiProvider } = await import('../payments/providers/monei');
    const result = await new MoneiProvider('k', 's').executeRecurring(charge);
    expect(result).toMatchObject({ success: false, providerStatus: 'PENDING' });
  });

  it('reports the response code and message on success, without calling them an error (#4694)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      id: 'pay_r', status: 'SUCCEEDED', statusCode: 'E000', statusMessage: 'Transaction approved',
    }), { status: 200 })));
    const { MoneiProvider } = await import('../payments/providers/monei');
    expect(await new MoneiProvider('k', 's').executeRecurring(charge)).toMatchObject({
      success: true, responseCode: 'E000', responseMessage: 'Transaction approved', errorCode: null, errorMessage: null,
    });
  });

  it("an HTTP error carries MONEI's own error status and keeps the detail", async () => {
    const body = '{"status":"BadRequestError","statusCode":400,"message":"Invalid input: expected \\"recurring\\" at \\"body.sequence.type\\""}';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 400 })));
    const { MoneiProvider } = await import('../payments/providers/monei');
    const { ProviderHttpError } = await import('../domain/providerCallError');
    const err = await new MoneiProvider('k', 's').executeRecurring(charge).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderHttpError);
    expect(err).toMatchObject({ httpStatus: 400, providerStatus: 'BadRequestError' });
    expect(err.message).toContain('Monei API error 400');
    expect(err.message).toContain('body.sequence.type');
  });

  it('an HTTP error whose body names no status, and a call with no answer, carry none', async () => {
    const { MoneiProvider } = await import('../payments/providers/monei');
    const { providerErrorStatusOf } = await import('../domain/providerCallError');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad gateway', { status: 502 })));
    expect(providerErrorStatusOf(await new MoneiProvider('k', 's').executeRecurring(charge).catch((e) => e))).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(providerErrorStatusOf(await new MoneiProvider('k', 's').executeRecurring(charge).catch((e) => e))).toBeNull();
  });
});

describe('MoneiProvider.createCardVerificationRequest()', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens a recurring sequence, so MONEI returns the sequenceId a later charge needs', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: 'pay_v', status: 'PENDING', nextAction: { redirectUrl: 'https://pay.test' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { MoneiProvider } = await import('../payments/providers/monei');
    await new MoneiProvider('k', 's').createCardVerificationRequest({
      orderId: 'o-v', currency: 'EUR', description: 'Card verification', memberEmail: 'm@test.com',
      okUrl: 'https://ok', koUrl: 'https://ko', notificationUrl: 'https://cb',
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      amount: 0, transactionType: 'VERIF', generatePaymentToken: true, sequence: { type: 'recurring' },
    });
  });
});

describe('MoneiProvider.createPaymentRequest() (#4437)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const params = {
    orderId: 'o-p', amount: 2500, currency: 'EUR', description: 'Cart', memberEmail: 'm@test.com',
    okUrl: 'https://ok', koUrl: 'https://ko', notificationUrl: 'https://cb',
  };
  async function sentBody(extra: object): Promise<any> {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: 'pay_p', status: 'PENDING', nextAction: { redirectUrl: 'https://pay.test' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { MoneiProvider } = await import('../payments/providers/monei');
    await new MoneiProvider('k', 's').createPaymentRequest({ ...params, ...extra });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    return JSON.parse(String(init.body));
  }

  it('opens a recurring sequence on a first payment, still charging its real amount', async () => {
    const body = await sentBody({ startRecurringSequence: true });
    expect(body).toMatchObject({ amount: 2500, generatePaymentToken: true, sequence: { type: 'recurring' } });
    expect(body.transactionType).toBeUndefined();
  });

  it('opens no sequence when the payer already holds one', async () => {
    const body = await sentBody({ startRecurringSequence: false });
    expect(body).toMatchObject({ amount: 2500, generatePaymentToken: true });
    expect(body.sequence).toBeUndefined();
    expect((await sentBody({})).sequence).toBeUndefined();
  });
});

describe('MoneiProvider.confirmWithSavedMethod() (#4124)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (body: object) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));

  it("confirms the created payment with the stored token and reports MONEI's status", async () => {
    const fetchMock = answer({ id: 'pay_1', orderId: 'o', status: 'SUCCEEDED', nextAction: { redirectUrl: 'https://members.test/payment/success' } });
    vi.stubGlobal('fetch', fetchMock);
    const { MoneiProvider } = await import('../payments/providers/monei');
    const out = await new MoneiProvider('k', 's').confirmWithSavedMethod({ providerRef: 'pay_1', paymentToken: 'tok_1' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.monei.com/v1/payments/pay_1/confirm');
    expect(JSON.parse(String(init.body))).toEqual({ paymentToken: 'tok_1' });
    // A payment with an outcome has no challenge, whatever `nextAction` says.
    expect(out).toMatchObject({ providerStatus: 'SUCCEEDED', redirectUrl: null });
  });

  it('reports the challenge URL while the payment is still pending', async () => {
    vi.stubGlobal('fetch', answer({ id: 'pay_1', orderId: 'o', status: 'PENDING', nextAction: { redirectUrl: 'https://secure.monei.com/3ds/x' } }));
    const { MoneiProvider } = await import('../payments/providers/monei');
    const out = await new MoneiProvider('k', 's').confirmWithSavedMethod({ providerRef: 'pay_1', paymentToken: 'tok_1' });
    expect(out).toMatchObject({ providerStatus: 'PENDING', redirectUrl: 'https://secure.monei.com/3ds/x' });
  });

  it('reports a rejection with its code', async () => {
    vi.stubGlobal('fetch', answer({ id: 'pay_1', orderId: 'o', status: 'FAILED', statusCode: 'E501', statusMessage: 'Card rejected' }));
    const { MoneiProvider } = await import('../payments/providers/monei');
    const out = await new MoneiProvider('k', 's').confirmWithSavedMethod({ providerRef: 'pay_1', paymentToken: 'tok_1' });
    expect(out).toEqual({ providerStatus: 'FAILED', redirectUrl: null, errorCode: 'E501', errorMessage: 'Card rejected' });
  });

  it('throws when MONEI refuses the request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad token', { status: 400 })));
    const { MoneiProvider } = await import('../payments/providers/monei');
    await expect(new MoneiProvider('k', 's').confirmWithSavedMethod({ providerRef: 'pay_1', paymentToken: 'tok_1' })).rejects.toThrow();
  });
});
