// #4563 — the Members App names every manual adjustment with its type and figure, in the words the
// Admin's Billing Event uses, both in the Summary before paying and on a past payment's lines.
import { describe, expect, it } from 'vitest';
import { IntlMessageFormat } from 'intl-messageformat';
import { reviewLineReasons, summaryReasonText, type MemberLineReason } from '../lib/memberProducts';
import { formatPaymentAmount } from '../lib/memberPayments';
import { DEFAULT_GYM_FORMAT } from '../lib/gymFormat';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';

const r = (code: string, action: string, value: number | null, gross_value?: number): MemberLineReason =>
  ({ type: 'manual_adjustment', source: 'personal', code, action, value, name: null, ...(gross_value != null ? { gross_value } : {}) });

function words(reasons: MemberLineReason[], messages: any, locale: string): string[] {
  const translate = (key: string, values?: Record<string, string | number>) => {
    const [ns, k] = key.split('.');
    return String(new IntlMessageFormat(messages[ns][k], locale).format(values));
  };
  return reviewLineReasons({ reasons } as any).map((x) =>
    `${translate(x.typeKey)}: ${summaryReasonText(x, translate, (n) => formatPaymentAmount(n, 'EUR', DEFAULT_GYM_FORMAT) ?? '')}`);
}

const ALL = [
  r('direct_waive', 'waive', null),
  r('direct_discount', 'percentage_discount', 10),
  r('direct_fixed_discount', 'fixed_discount', 8.26, 10),
  r('direct_fixed_price', 'fixed_price', 20.66, 25),
];

describe('manual adjustment reasons (#4563)', () => {
  it('states each supported type with its value, the typed VAT-inclusive figure for an amount', () => {
    expect(words(ALL, en, 'en')).toEqual([
      'Manual adjustment: Waive',
      'Manual adjustment: 10% discount',
      'Manual adjustment: 10,00 € fixed discount',
      'Manual adjustment: Fixed price 25,00 €',
    ]);
  });

  it('reads the same in Spanish and Catalan', () => {
    expect(words(ALL, es, 'es')).toEqual([
      'Ajuste manual: Exención',
      'Ajuste manual: 10% de descuento',
      'Ajuste manual: Descuento fijo de 10,00 €',
      'Ajuste manual: Precio fijo 25,00 €',
    ]);
    expect(words(ALL, ca, 'ca')).toEqual([
      'Ajust manual: Exempció',
      'Ajust manual: 10% de descompte',
      'Ajust manual: Descompte fix de 10,00 €',
      'Ajust manual: Preu fix 25,00 €',
    ]);
  });

  it('a reason stored without its figure reads its type alone', () => {
    expect(words([r('direct_fixed_discount', 'fixed_discount', 5)], en, 'en')).toEqual(['Manual adjustment: Fixed discount']);
  });

  it('labels the payment method explicitly in every language', () => {
    for (const [m, loc] of [[en, 'en'], [es, 'es'], [ca, 'ca']] as const) {
      const text = String(new IntlMessageFormat((m as any).payments.payment_method, loc).format({ name: 'Members App' }));
      expect(text).toMatch(/Members App$/);
      expect(text.length).toBeGreaterThan('Members App'.length);
    }
  });
});
