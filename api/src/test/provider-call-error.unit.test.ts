// #4126 — what an attempt records when the provider call itself failed.
import { describe, expect, it } from 'vitest';
import {
  describeProviderCallError, PROVIDER_CALL_FAILURE_MESSAGE_MAX, PROVIDER_UNREACHABLE_CODE, sanitizeProviderMessage,
} from '../domain/providerCallError';

describe('describeProviderCallError', () => {
  it('reads the HTTP status the provider answered with', () => {
    const f = describeProviderCallError(new Error('Monei API error 422: {"message":"Invalid sequence"}'));
    expect(f.code).toBe('provider_http_422');
    expect(f.message).toContain('Invalid sequence');
  });

  it('a call with no HTTP answer is unreachable', () => {
    expect(describeProviderCallError(new Error('fetch failed')).code).toBe(PROVIDER_UNREACHABLE_CODE);
    expect(describeProviderCallError(new Error('The operation was aborted due to timeout')).code).toBe(PROVIDER_UNREACHABLE_CODE);
  });

  it('never returns an empty message, whatever was thrown', () => {
    expect(describeProviderCallError(undefined).message).toBe('Payment provider call failed');
    expect(describeProviderCallError('boom').message).toBe('boom');
  });
});

describe('sanitizeProviderMessage', () => {
  it('redacts the values sent to the provider and card-number-like runs', () => {
    const out = sanitizeProviderMessage(
      'error token=abc123secret seq=SEQ-987 pan 4242 4242 4242 4242 and 4000056655665556',
      ['abc123secret', 'SEQ-987'],
    );
    expect(out).not.toMatch(/abc123secret|SEQ-987|4242|4000056655665556/);
    expect(out).toContain('[redacted]');
  });

  it('keeps short numbers such as an HTTP status or an amount', () => {
    expect(sanitizeProviderMessage('Monei API error 502: amount 2999')).toBe('Monei API error 502: amount 2999');
  });

  it('collapses whitespace and truncates to the column', () => {
    const out = sanitizeProviderMessage(`a\n\n  b ${'x'.repeat(1000)}`);
    expect(out.startsWith('a b ')).toBe(true);
    expect(out.length).toBe(PROVIDER_CALL_FAILURE_MESSAGE_MAX);
  });
});

// #4140 — the one provider status a thrown call may carry, and how every decider reads it.
import { ProviderHttpError } from '../domain/providerCallError';
import { classifyProviderStatus, isProviderErrorStatus, normalizePaymentStatus, paymentStatusOf } from '../domain/providerPaymentStatus';
import { chargeGuard } from '../domain/chargeGuard';
import { canCancelPending } from '../domain/productSet';

describe('provider error status (#4140)', () => {
  it('an HTTP error answered with a status reports it; anything else reports none', () => {
    const http = new ProviderHttpError('Monei', 400, '{"status":"BadRequestError","statusCode":400,"message":"Invalid input"}');
    expect(describeProviderCallError(http)).toMatchObject({ code: 'provider_http_400', providerStatus: 'BadRequestError' });
    expect(describeProviderCallError(new ProviderHttpError('Monei', 502, 'bad gateway')).providerStatus).toBeNull();
    expect(describeProviderCallError(new ProviderHttpError('Monei', 400, '{"status":"SUCCEEDED"}')).providerStatus).toBeNull();
    expect(describeProviderCallError(new Error('The operation was aborted due to timeout')).providerStatus).toBeNull();
  });

  it('normalizes to error, and leaves the payment statuses as they were', () => {
    expect(normalizePaymentStatus('BadRequestError')).toBe('error');
    expect(normalizePaymentStatus('UnauthorizedError')).toBe('error');
    expect(normalizePaymentStatus('PENDING')).toBe('pending');
    expect(normalizePaymentStatus('SUCCEEDED')).toBe('completed');
    expect(normalizePaymentStatus('FAILED')).toBe('failed');
    expect(normalizePaymentStatus(null)).toBeNull();
    expect(normalizePaymentStatus('SOMETHING_NEW')).toBeNull();
    expect(isProviderErrorStatus('FAILED')).toBe(false);
    expect(classifyProviderStatus('BadRequestError')).toBe('unknown');
    expect(paymentStatusOf('BadRequestError')).toBeNull();
    expect(paymentStatusOf('PENDING')).toBe('PENDING');
  });

  it('decides nothing: an attempt carrying one is read as an attempt with no provider status', () => {
    const attempt = (status: string) => [{ id: 1, method: 'provider' as const, providerStatus: 'BadRequestError', providerRef: null, status }];
    // Still pending: an unknown outcome, exactly as with no status.
    expect(chargeGuard(attempt('pending'))).toMatchObject({ allowed: false, reason: 'unknown_outcome' });
    // Written off or recorded failed: the obligation may be charged again.
    expect(chargeGuard(attempt('expired'))).toEqual({ allowed: true });
    expect(chargeGuard(attempt('failed'))).toEqual({ allowed: true });
    expect(canCancelPending([{ providerRef: null, providerStatus: 'BadRequestError', status: 'pending' }])).toBe(true);
    expect(canCancelPending([{ providerRef: null, providerStatus: null, status: 'pending' }])).toBe(true);
  });
});
