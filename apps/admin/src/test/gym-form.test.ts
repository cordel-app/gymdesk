// #3931: Cordel → Gyms' one Gym form (pure half).

import { describe, expect, it } from 'vitest';
import { TAX_PROFILE_LAYOUT } from '../app/[locale]/tax-compliance/taxComplianceView';
import {
  GYM_CONTACT_LAYOUT,
  copyContactToFiscal,
  orderCountryOptions,
  emptyGymForm,
  gymFormErrors,
  gymToForm,
  regionLabelKey,
  toGymPayload,
} from '../components/gyms/gymForm';

const options = { countries: ['ES', 'FR'], tax_id_types: { ES: ['nif', 'nie', 'vat', 'other'], FR: ['siren', 'siret', 'vat', 'other'] } };

describe('gymForm', () => {
  it('reports every missing required field of the three sections beside itself', () => {
    const errors = gymFormErrors(emptyGymForm(null));
    expect(Object.keys(errors).sort()).toEqual([
      'cif', 'contact_first_name', 'contact_last_name', 'contact_phone', 'contact_tax_id',
      'country_code', 'fiscal_address', 'legal_name', 'name', 'payment_provider_id', 'terms_conditions_url',
    ]);
  });

  // #4192
  it('requires a valid Terms & Conditions URL for a new gym, not for an existing one without terms', () => {
    const f = emptyGymForm(1);
    expect(gymFormErrors({ ...f, terms_conditions_url: 'ftp://gym.example/terms' }).terms_conditions_url).toBe('error_terms_conditions_url_invalid');
    expect(gymFormErrors({ ...f, terms_conditions_url: 'gym.example/terms' }).terms_conditions_url).toBe('error_terms_conditions_url_invalid');
    expect(gymFormErrors({ ...f, terms_conditions_url: 'https://gym.example/terms' }).terms_conditions_url).toBeUndefined();
    expect(gymFormErrors(f, { requireTermsUrl: false }).terms_conditions_url).toBeUndefined();
    expect(toGymPayload(f)).not.toHaveProperty('terms_conditions_url');
    expect(toGymPayload({ ...f, terms_conditions_url: ' https://gym.example/terms ' }).terms_conditions_url).toBe('https://gym.example/terms');
    expect(gymToForm({ name: 'G', terms_conditions_url: 'https://g.example/t' }, 1).terms_conditions_url).toBe('https://g.example/t');
  });

  it('copies the contact address onto the fiscal address as an independent copy', () => {
    const f = emptyGymForm(1);
    f.contact = { ...f.contact, contact_address: 'Carrer Major 1', contact_city: 'Girona', contact_country_code: 'ES', contact_postal_code: '17001' };
    f.fiscal = { ...f.fiscal, country_code: 'FR', tax_id_type: 'siren' };
    const copied = copyContactToFiscal(f, options);
    expect(copied.fiscal).toMatchObject({ fiscal_address: 'Carrer Major 1', fiscal_city: 'Girona', fiscal_postal_code: '17001', country_code: 'ES', tax_id_type: '' });
    const edited = { ...copied, fiscal: { ...copied.fiscal, fiscal_address: 'Other 2' } };
    expect(edited.contact.contact_address).toBe('Carrer Major 1');
  });

  it('prepopulates Edit from the row and sends blanks as nulls', () => {
    const f = gymToForm({ name: 'G', description: null, contact_first_name: 'Ana', legal_name: 'G SL', cif: 'B12345678' }, 3);
    expect(f.contact.contact_first_name).toBe('Ana');
    expect(f.fiscal.legal_name).toBe('G SL');
    const payload = toGymPayload(f);
    expect(payload).toMatchObject({ name: 'G', description: null, payment_provider_id: 3, contact_first_name: 'Ana', contact_phone: null, cif: 'B12345678' });
  });

  it('names the region by country', () => {
    expect(regionLabelKey('ES')).toBe('label_region_province');
    expect(regionLabelKey('')).toBe('label_region');
  });

  // #3949
  it('ends both addresses in one row: postal code, city, region, country', () => {
    expect(GYM_CONTACT_LAYOUT.filter((l) => l.addressRow).map((l) => l.key)).toEqual([
      'contact_postal_code', 'contact_city', 'contact_region', 'contact_country_code',
    ]);
    expect(TAX_PROFILE_LAYOUT.filter((l) => l.addressRow).map((l) => l.key)).toEqual([
      'fiscal_postal_code', 'fiscal_city', 'fiscal_region', 'country_code',
    ]);
    // The row is the end of each section, below the two address lines.
    for (const layout of [GYM_CONTACT_LAYOUT, TAX_PROFILE_LAYOUT] as const) {
      const first = layout.findIndex((l) => l.addressRow);
      expect(layout.slice(first).every((l) => l.addressRow)).toBe(true);
      expect(layout[first - 1].full).toBe(true);
    }
    // One country field per section, no duplicate.
    expect(TAX_PROFILE_LAYOUT.filter((l) => l.key === 'country_code')).toHaveLength(1);
  });

  it('copies the full address, the contact NIF and the full name as an independent copy', () => {
    const f = emptyGymForm(1);
    f.contact = {
      ...f.contact,
      contact_first_name: ' Ana ', contact_last_name: 'Puig', contact_tax_id: '12345678Z',
      contact_address: 'Carrer Major 1', contact_address_line2: '2n 1a', contact_postal_code: '17001',
      contact_city: 'Girona', contact_region: 'Girona', contact_country_code: 'ES',
    };
    const copied = copyContactToFiscal(f, options);
    expect(copied.fiscal).toMatchObject({
      legal_name: 'Ana Puig', cif: '12345678Z', fiscal_address: 'Carrer Major 1', fiscal_address_line2: '2n 1a',
      fiscal_postal_code: '17001', fiscal_city: 'Girona', fiscal_region: 'Girona', country_code: 'ES', tax_id_type: 'nif',
    });
    const contactEdited = { ...copied, contact: { ...copied.contact, contact_tax_id: '87654321X', contact_last_name: 'Vila' } };
    expect(contactEdited.fiscal.cif).toBe('12345678Z');
    expect(contactEdited.fiscal.legal_name).toBe('Ana Puig');
    const fiscalEdited = { ...copied, fiscal: { ...copied.fiscal, legal_name: 'Ana Puig SL' } };
    expect(fiscalEdited.contact.contact_first_name).toBe(' Ana ');
  });

  it('starts a new gym on NIF and keeps an existing gym\'s stored type', () => {
    expect(emptyGymForm(1).fiscal.tax_id_type).toBe('nif');
    expect(gymToForm({ name: 'G', country_code: 'ES', tax_id_type: 'nie' }, 1).fiscal.tax_id_type).toBe('nie');
    expect(gymToForm({ name: 'G', tax_id_type: null }, 1).fiscal.tax_id_type).toBe('');
  });

  it('offers Spain first and keeps the other countries in their order', () => {
    const list = [{ c: 'DE', label: 'Alemania' }, { c: 'ES', label: 'España' }, { c: 'FR', label: 'Francia' }];
    const { first, rest } = orderCountryOptions(list);
    expect(first?.c).toBe('ES');
    expect(rest.map((x) => x.c)).toEqual(['DE', 'FR']);
    expect(orderCountryOptions([{ c: 'FR', label: 'France' }])).toEqual({ first: null, rest: [{ c: 'FR', label: 'France' }] });
  });
});
