// #4865 — why a cart confirmation failed, in codes staff may see; every code is worded in the admin app.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIRMATION_REASONS, CONFIRMATION_STAGES, confirmationReason } from '../domain/confirmationDiagnostic';
import { ProviderHttpError } from '../domain/providerCallError';

const dbError = (code: string, extra: object = {}) => Object.assign(new Error('Unknown column x'), { code, sqlState: '40001', ...extra });

describe('confirmationReason() (#4865)', () => {
  it.each([
    ['a deadlock', dbError('ER_LOCK_DEADLOCK'), 'data_busy'],
    ['a lock wait timeout', dbError('ER_LOCK_WAIT_TIMEOUT'), 'data_busy'],
    ['a lost connection', Object.assign(new Error('closed'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }), 'data_unavailable'],
    ['a refused connection to the database', Object.assign(new Error('connect'), { code: 'ECONNREFUSED', fatal: true }), 'data_unavailable'],
    ['any other database error', dbError('ER_BAD_FIELD_ERROR'), 'data_not_saved'],
    ['a database error kept as the cause', new Error('wrapped', { cause: dbError('ER_DUP_ENTRY') }), 'data_not_saved'],
    ['an HTTP error of the provider', new ProviderHttpError('Monei', 401, '{}'), 'provider_refused'],
    ['a programming error', new TypeError('x is undefined'), null],
    ['a thrown string', 'boom', null],
  ])('%s', (_name, err, reason) => {
    expect(confirmationReason(err, 'confirm_cart')).toBe(reason);
  });

  it('a call that got no answer is the provider\'s only in a step that calls it', () => {
    const unanswered = new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });
    expect(confirmationReason(unanswered, 'create_provider_payment')).toBe('provider_unreachable');
    expect(confirmationReason(unanswered, 'confirm_cart')).toBeNull();
    expect(confirmationReason(unanswered, null)).toBeNull();
  });
});

// Here and not beside the admin's tests: the codes are declared in the API.
it.each(['en', 'es', 'ca'])('every step and reason is worded in %s', (locale) => {
  const { members } = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'apps/admin/locales/base', `${locale}.json`), 'utf8'));
  const keys = [...CONFIRMATION_STAGES.map((s) => `confirm_stage_${s}`), ...CONFIRMATION_REASONS.map((r) => `confirm_reason_${r}`)];
  expect(keys.filter((k) => !members[k])).toEqual([]);
});
