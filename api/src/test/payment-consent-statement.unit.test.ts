import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { paymentConsentAmount } from '../../../apps/member/src/lib/paymentTerms';

// #4426 — the Members App payment consent states the amount of the payment
// authorised now and, as a separate general statement, that the gym may charge
// the recurring services the member contracted. It never attaches a plan's
// cadence to the current amount, so a one-off (an annual insurance fee, a
// standalone purchase) is never worded as a monthly charge. In the API suite
// for #1009's reason: CI runs `npm test` in `api/` only.

const MEMBER = join(__dirname, '..', '..', '..', 'apps', 'member');
const read = (...p: string[]) => readFileSync(join(MEMBER, ...p), 'utf-8');
const locale = (l: string) => JSON.parse(read('locales', 'base', `${l}.json`)).payment_consent;

/** next-intl's ICU message, resolved by hand for the plain-text check. */
function render(message: string, values: Record<string, string>): string {
  return message
    .replace(/<\/?b>/g, '')
    .replace(/\{(\w+)\}/g, (_, k) => values[k]);
}

const SPANISH_TITLE = 'Autorización de pago y cargos recurrentes';
const SPANISH_BODY = 'Al continuar, autorizas a {gymName} a cobrar {amount} € correspondientes a este pago. '
  + 'Asimismo, aceptas que {gymName} pueda realizar cargos periódicos por los servicios recurrentes que tengas '
  + 'contratados, de acuerdo con las condiciones, los importes y la periodicidad de cada servicio.';

describe('#4426 the Spanish consent copy', () => {
  it('is the exact wording, with the gym name and the amount bold', () => {
    const es = locale('es');
    expect(es.title).toBe(SPANISH_TITLE);
    expect(es.body.replace(/<\/?b>/g, '')).toBe(SPANISH_BODY);
    expect(es.body).toContain('<b>{gymName}</b> a cobrar <b>{amount} €</b>');
  });

  it('resolves the gym name and this payment\'s own amount', () => {
    const text = render(locale('es').body, { gymName: 'Cordel Gym', amount: paymentConsentAmount(45, 'comma_decimal') });
    expect(text).toContain('autorizas a Cordel Gym a cobrar 45,00 € correspondientes a este pago.');
    expect(text).toContain('aceptas que Cordel Gym pueda realizar cargos periódicos');
  });
});

describe('#4426 every locale keeps the two statements apart', () => {
  for (const l of ['en', 'es', 'ca']) {
    it(`${l}: one title and body, no cadence, no card, no one-off variant`, () => {
      const ns = locale(l);
      for (const retired of ['title_once', 'body_once', 'checkbox_once']) expect(ns[retired]).toBeUndefined();
      expect(ns.body).toMatch(/\{gymName\}/);
      expect(ns.body).toMatch(/\{amount\} €/);
      // The amount is the current payment's; no cadence placeholder can attach one to it.
      expect(ns.body).not.toMatch(/\{interval\}|\{currency\}/);
      // The recurring authorisation names no payment method.
      expect(ns.body).not.toMatch(/tarjeta|targeta|card/i);
      expect(ns.checkbox).toMatch(/<terms>.+<\/terms>/);
    });
  }
});

describe('#4426 the amount stated', () => {
  it('is always two decimals in the gym number format', () => {
    expect(paymentConsentAmount(45, 'comma_decimal')).toBe('45,00');
    expect(paymentConsentAmount(1234.5, 'comma_decimal')).toBe('1.234,50');
    expect(paymentConsentAmount(1234.5, 'dot_decimal')).toBe('1,234.50');
    expect(paymentConsentAmount(0.1 + 0.2, 'comma_decimal')).toBe('0,30');
  });

  it('reads — when no amount is known, never 0', () => {
    expect(paymentConsentAmount(null)).toBe('—');
    expect(paymentConsentAmount(undefined)).toBe('—');
    expect(paymentConsentAmount(Number.NaN)).toBe('—');
  });
});

describe('#4426 wiring', () => {
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const modals = [
    strip(read('src', 'components', 'MemberCart.tsx')),
    strip(read('src', 'app', '[locale]', 'membership', 'page.tsx')),
  ];

  // A one-off (event payment, standalone purchase, an annual insurance fee in a
  // cart) and a plan's own recurring fee are worded by the same statement: no
  // modal reads a cadence to decide or fill the consent.
  it('both consent modals render the one shared statement and read no cadence for it', () => {
    for (const s of modals) {
      expect(s).toContain('<PaymentConsentStatement');
      expect(s).toContain('paymentConsentAmount(');
      expect(s).not.toMatch(/payment_consent\.(title|body)/);
      expect(s).not.toMatch(/consentCadence|consentInterval|consentRecurring/);
      expect(s).not.toMatch(/<PaymentTermsConsent[^>]*recurring=/);
    }
  });

  it('the statement fills only the gym name and the amount', () => {
    const c = strip(read('src', 'components', 'PaymentConsentStatement.tsx'));
    expect(c).toContain("t.rich('body'");
    expect(c).toContain("t('title')");
    expect(c).not.toMatch(/interval|cadence|billing_unit/);
  });
});
