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
