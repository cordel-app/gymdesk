// #3931: Cordel → Gyms' one Gym form (pure half).

import { describe, expect, it } from 'vitest';
import {
  copyContactToFiscal,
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
      'country_code', 'fiscal_address', 'legal_name', 'name', 'payment_provider_id',
    ]);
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
});
