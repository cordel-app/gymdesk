// #4865 — what a log line keeps of the original error, and what it never holds.
import { describe, expect, it } from 'vitest';
import { describeError } from '../domain/errorDetails';
import { ProviderHttpError } from '../domain/providerCallError';

describe('describeError', () => {
  it('keeps the type, message, stack, driver fields and the whole cause chain', () => {
    const driver = Object.assign(new Error("Unknown column 'x'"), {
      code: 'ER_BAD_FIELD_ERROR', errno: 1054, sqlState: '42S22', sqlMessage: "Unknown column 'x'", sql: 'SELECT x FROM t WHERE id = ?',
    });
    const out = describeError(new TypeError('wrapped', { cause: driver }));
    expect(out).toMatchObject({
      type: 'TypeError', message: 'wrapped',
      cause: { message: "Unknown column 'x'", code: 'ER_BAD_FIELD_ERROR', errno: 1054, sqlState: '42S22', sql: 'SELECT x FROM t WHERE id = ?' },
    });
    expect(out.stack).toContain('error-details.unit.test.ts');
    expect(out.cause!.stack).toContain('error-details.unit.test.ts');
  });

  it('keeps the provider status and redacts credentials, cards and emails in every text', () => {
    const err = new ProviderHttpError('Monei', 400,
      '{"status":"BadRequestError","message":"bad amount","paymentToken":"tok_live_1","sequenceId":"seq-value","email":"ana@example.com","card":"4242 4242 4242 4242","ref":"named-secret"}');
    const out = describeError(err, ['named-secret']);
    expect(out).toMatchObject({ type: 'ProviderHttpError', httpStatus: 400, providerStatus: 'BadRequestError' });
    expect(out.message).toContain('bad amount');
    for (const secret of ['tok_live_1', 'seq-value', 'ana@example.com', '4242 4242', 'named-secret']) {
      expect(JSON.stringify(out)).not.toContain(secret);
    }
  });

  it('never copies a property it does not know, and survives a self-referencing cause', () => {
    const err: any = Object.assign(new Error('x'), { config: { headers: { authorization: 'key-value' } }, body: 'iban-value' });
    err.cause = err;
    const text = JSON.stringify(describeError(err));
    expect(text).not.toContain('key-value');
    expect(text).not.toContain('iban-value');
  });

  it('describes a thrown value that is not an Error', () => {
    expect(describeError('boom')).toEqual({ type: 'string', message: 'boom' });
    expect(describeError(null)).toMatchObject({ message: 'null' });
  });
});
