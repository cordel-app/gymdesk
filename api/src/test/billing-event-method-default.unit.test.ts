// #4904: the billing run reads `billing_events.payment_method` and nothing else, so an event written
// without it would be marked Failed. Every writer in the API names the column.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { initialEventPaymentMethod } from '../domain/billingEventPaymentMethod';

describe('initialEventPaymentMethod (#4904)', () => {
  it('is the payer default, Automated when none is stored, and nothing for an unknown value', () => {
    expect(['automated', 'members_app', 'cash', 'card'].map(initialEventPaymentMethod)).toEqual(['automated', 'members_app', 'cash', 'card']);
    expect([null, undefined, ''].map(initialEventPaymentMethod)).toEqual(['automated', 'automated', 'automated']);
    expect(initialEventPaymentMethod('bitcoin')).toBeNull();
  });
});

describe('every writer of a Billing Event (#4904)', () => {
  it('writes its payment method', () => {
    const dir = join(__dirname, '../api');
    const inserts = readdirSync(dir).filter((f) => f.endsWith('.ts')).flatMap((f) =>
      [...readFileSync(join(dir, f), 'utf8').matchAll(/INSERT INTO billing_events\s*\(([^)]*)\)/g)].map((m) => ({ file: f, columns: m[1] })));
    expect(inserts.length).toBeGreaterThan(10);
    expect(inserts.filter((i) => !/\bpayment_method\b/.test(i.columns)).map((i) => i.file)).toEqual([]);
  });
});
