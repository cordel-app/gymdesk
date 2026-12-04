// #3931: the Contact Person rule (`domain/gymContact.ts`).

import { describe, expect, it } from 'vitest';
import { EMPTY_GYM_CONTACT, parseGymContactInput } from '../domain/gymContact';

const complete = {
  contact_first_name: 'Ana', contact_last_name: 'García', contact_tax_id: '12.345.678-z', contact_phone: '+34 600 000 000',
};

describe('parseGymContactInput', () => {
  it('normalises the NIF and the country', () => {
    const r = parseGymContactInput({ ...complete, contact_country_code: 'es' }, EMPTY_GYM_CONTACT, { requireComplete: true });
    expect(r).toEqual({ ok: true, changes: { ...complete, contact_tax_id: '12345678Z', contact_country_code: 'ES' } });
  });

  it('requires the four contact fields when asked', () => {
    const r = parseGymContactInput({ contact_first_name: 'Ana' }, EMPTY_GYM_CONTACT, { requireComplete: true });
    expect(r).toEqual({ ok: false, error: 'contact_last_name is required' });
  });

  it('reads a stored value for a field the body does not mention', () => {
    const stored = { ...EMPTY_GYM_CONTACT, ...complete };
    expect(parseGymContactInput({ contact_phone: '611 111 111' }, stored, { requireComplete: true }).ok).toBe(true);
  });

  it('treats a blank value as a clear, and refuses clearing a required one', () => {
    const stored = { ...EMPTY_GYM_CONTACT, ...complete };
    expect(parseGymContactInput({ contact_phone: '  ' }, stored, { requireComplete: true }))
      .toEqual({ ok: false, error: 'contact_phone is required' });
    expect(parseGymContactInput({ contact_city: '' }, stored, { requireComplete: true }))
      .toEqual({ ok: true, changes: { contact_city: null } });
  });

  it('refuses malformed values rather than coercing them', () => {
    expect(parseGymContactInput({ contact_phone: 'call me' }, EMPTY_GYM_CONTACT, { requireComplete: false }).ok).toBe(false);
    expect(parseGymContactInput({ contact_country_code: 'XX' }, EMPTY_GYM_CONTACT, { requireComplete: false }).ok).toBe(false);
    expect(parseGymContactInput({ contact_first_name: 7 }, EMPTY_GYM_CONTACT, { requireComplete: false }).ok).toBe(false);
  });

  it('asks nothing of an optional body', () => {
    expect(parseGymContactInput({}, EMPTY_GYM_CONTACT, { requireComplete: false })).toEqual({ ok: true, changes: {} });
  });
});
