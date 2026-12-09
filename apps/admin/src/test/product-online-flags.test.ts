import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  mandatoryChange,
  mandatoryDisabled,
  mandatoryOnlineChange,
  mandatoryOnlineDisabled,
  newProductFormValues,
  onlineProductChange,
  toProductFormValues,
  toProductPayload,
} from '@/app/[locale]/financials/products/productProfile';

// #3743 — Online product / Mandatory online / Mandatory on the Product form.

describe('the form mirrors the API rule between the three flags', () => {
  it('enabling Online product clears and disables Mandatory', () => {
    const form = { ...newProductFormValues(), mandatory: true };
    const next = { ...form, ...onlineProductChange(true) };
    expect(next).toMatchObject({ online_product: true, mandatory: false, mandatory_online: false });
    expect(mandatoryDisabled(next)).toBe(true);
    expect(mandatoryOnlineDisabled(next)).toBe(false);
  });

  it('Mandatory online is unavailable until Online product is on, and turning Online off clears it', () => {
    expect(mandatoryOnlineDisabled(newProductFormValues())).toBe(true);
    const online = { ...newProductFormValues(), ...onlineProductChange(true), ...mandatoryOnlineChange(true) };
    expect(online.mandatory_online).toBe(true);
    const off = { ...online, ...onlineProductChange(false) };
    expect(off).toMatchObject({ online_product: false, mandatory_online: false });
  });

  it('Mandatory and Mandatory online are mutually exclusive', () => {
    expect(mandatoryOnlineChange(true)).toEqual({ mandatory_online: true, mandatory: false });
    expect(mandatoryChange(true)).toEqual({ mandatory: true, mandatory_online: false });
  });

  it('round-trips the stored flags and never submits a refused combination', () => {
    const form = toProductFormValues({
      name: 'Online coaching', type: 'service', units: null, description: null, amount: '10',
      billing_frequency: 'month', status: 'active', enrollment_status: 'public', notes: null,
      package_information: null, validity_days: null, tax_rate_id: null, mandatory: 0,
      online_product: 1, mandatory_online: 1,
    });
    expect(form).toMatchObject({ online_product: true, mandatory_online: true, mandatory: false });
    const payload = toProductPayload({ ...form, mandatory: true }, 'sessions');
    expect(payload).toMatchObject({ online_product: true, mandatory_online: true, mandatory: false });
  });
});

describe('the page wiring', () => {
  const dir = join(__dirname, '..', 'app', '[locale]', 'financials', 'products');
  const page = readFileSync(join(dir, 'page.tsx'), 'utf-8');
  const chrome = readFileSync(join(__dirname, '..', 'components', 'products', 'ProductListChrome.tsx'), 'utf-8');

  it('draws the toggles in the requested order: Online product, Mandatory online, Mandatory, then the rest', () => {
    const order = ["t('label_online_product')", "t('label_mandatory_online')", "t('label_mandatory')", "t('one_time_purchase')", "t('one_per_member')"];
    const edit = page.slice(page.indexOf("case 'mandatory':"));
    const positions = order.map((k) => edit.indexOf(k));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('shows Sharing Type and Online as two columns, Online as a chip (#3882)', () => {
    expect(chrome).toContain("key: 'sharing_type', labelKey: 'col_sharing_type'");
    expect(chrome).toContain("key: 'online', labelKey: 'col_online'");
    expect(chrome).not.toContain('sharing_online');
    expect(chrome).toContain("t('online_chip_online')");
  });

  it('reads `—` for a product that is not online, never an Offline chip (#4202)', () => {
    expect(chrome).not.toContain('online_chip_offline');
    expect(chrome).toContain("{item.online_product\n          ? <OnlineChip t={t} />\n          : <span style={{ fontSize: 13, color: '#666' }}>—</span>}");
  });

  it('has every new label in en, es and ca', () => {
    for (const code of ['en', 'es', 'ca']) {
      const products = JSON.parse(readFileSync(join(__dirname, '..', '..', 'locales', 'base', `${code}.json`), 'utf-8')).products;
      for (const key of ['label_online_product', 'help_online_product', 'label_mandatory_online', 'help_mandatory_online', 'col_sharing_type', 'col_online', 'online_chip_online']) {
        expect(products[key], `${code}.${key}`).toBeTruthy();
      }
    }
  });
});
