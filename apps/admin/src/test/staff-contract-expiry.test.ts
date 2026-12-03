import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  CONTRACT_OPEN_ENDED_KEY,
  EMPTY_VALUE,
  STAFF_PROFILE_FIELDS,
  contractExpiry,
  formatStaffField,
} from '@/app/[locale]/staff/staffProfile';

// #3830 — a Staff contract with no end date read "Expires in 0 days": the API
// answers `contract_days_remaining: null` for it and the page ran it through
// `Number()`. It now reads as the app's shared open-ended label.

const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');

describe('contractExpiry()', () => {
  it('reads a contract with no end date as open-ended, whatever the days say', () => {
    expect(contractExpiry(null, null)).toEqual({ kind: 'open_ended' });
    expect(contractExpiry(undefined, 0)).toEqual({ kind: 'open_ended' });
    expect(contractExpiry('', null)).toEqual({ kind: 'open_ended' });
  });

  it('keeps the finite end date readings unchanged', () => {
    expect(contractExpiry('2026-12-01', -2)).toEqual({ kind: 'expired' });
    expect(contractExpiry('2026-12-03', 0)).toEqual({ kind: 'expires_in', days: 0 });
    expect(contractExpiry('2026-12-04', '1')).toEqual({ kind: 'expires_in', days: 1 });
    expect(contractExpiry('2027-01-02', 30)).toEqual({ kind: 'expires_in', days: 30 });
    expect(contractExpiry('2027-06-01', 180)).toBeNull();
  });
});

describe('the read-only Contract End Date', () => {
  const field = STAFF_PROFILE_FIELDS.find((f) => f.key === 'contract_end_date')!;
  const translate = (key: string) => `t:${key}`;

  it('reads open-ended when there is no end date', () => {
    expect(formatStaffField({ contract_end_date: null }, field, translate)).toBe(`t:${CONTRACT_OPEN_ENDED_KEY}`);
  });

  it('still reads other empty dates as the generic empty value', () => {
    const termination = STAFF_PROFILE_FIELDS.find((f) => f.key === 'termination_date')!;
    expect(formatStaffField({ termination_date: null }, termination, translate)).toBe(EMPTY_VALUE);
  });
});

describe('locale keys', () => {
  const expected = { en: 'Open-ended', es: 'Sin fecha de fin', ca: 'Sense data de fi' } as const;
  for (const [code, label] of Object.entries(expected)) {
    it(`${code} carries the shared open-ended wording and the expiry keys`, () => {
      const staff = JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf8')).staff;
      expect(staff[CONTRACT_OPEN_ENDED_KEY]).toBe(label);
      expect(staff.contract_expired).toBeTruthy();
      expect(staff.contract_expires_in).toContain('{days');
    });
  }
});
