import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  STAFF_PROFILES,
  STAFF_PROFILE_FIELDS,
  formatStaffField,
  staffProfileLabel,
  staffProfileLabelKey,
} from '@/app/[locale]/staff/staffProfile';
import { PROFILE_ROLE_MAP } from '@/config/permissions';

// #3956 — the Staff profile selector showed the canonical English values in
// every language. Each profile is shown by a localized label; the canonical
// value stays what the form submits, the API stores and the role map keys by.

const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');
const pageSrc = readFileSync(join(__dirname, '..', 'app', '[locale]', 'staff', 'page.tsx'), 'utf-8');

function staffMessages(code: string): Record<string, string> {
  return JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8')).staff;
}
const translateIn = (code: string) => {
  const messages = staffMessages(code);
  return (key: string) => messages[key] ?? key;
};

const EXPECTED: Record<string, Record<string, string>> = {
  'Gym Manager': { en: 'Gym Admin', es: 'Gym Admin', ca: 'Gym Admin' },
  'Personal Trainer': { en: 'Personal Trainer', es: 'Entrenador personal', ca: 'Entrenador personal' },
  'Front Desk': { en: 'Receptionist', es: 'Recepcionista', ca: 'Recepcionista' },
  'Accountant': { en: 'Accountant', es: 'Contable', ca: 'Comptable' },
  'Nutritionist': { en: 'Nutritionist', es: 'Nutricionista', ca: 'Nutricionista' },
};

describe('Staff profile labels (#3956)', () => {
  it('labels all five profiles exactly, in English, Spanish and Catalan', () => {
    expect([...STAFF_PROFILES].sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const profile of STAFF_PROFILES) {
      for (const code of ['en', 'es', 'ca']) {
        expect(staffProfileLabel(profile, translateIn(code)), `${profile} in ${code}`).toBe(EXPECTED[profile][code]);
      }
    }
  });

  it('keeps the canonical values, which are the keys of the role map', () => {
    for (const profile of STAFF_PROFILES) expect(PROFILE_ROLE_MAP[profile], profile).toBeTruthy();
    // The filter option's value is the canonical profile; only its text is the label.
    expect(pageSrc.match(/<option key=\{p\} value=\{p\}>\{profileLabel\(p\)\}<\/option>/g)?.length).toBe(1);
    // #4060: the form's checkbox carries the canonical profile as its value.
    expect(pageSrc).toContain('value={p}');
    expect(pageSrc).toContain('patchForm({ profiles: next');
  });

  it('never renders a canonical profile value on the page', () => {
    expect(pageSrc).not.toMatch(/\{(member|form)\.profile\}/);
    expect(pageSrc).not.toMatch(/label_profile'\), (member|form)\.profile\)/);
  });

  it('formats the read-only Profiles field through the labels', () => {
    const field = STAFF_PROFILE_FIELDS.find((f) => f.key === 'profiles')!;
    expect(formatStaffField({ profile: 'Front Desk' }, field, translateIn('es'))).toBe('Recepcionista');
    // #4060: every profile, in the canonical order.
    expect(formatStaffField({ profile: 'Personal Trainer', profiles: ['Nutritionist', 'Personal Trainer'] }, field, translateIn('es')))
      .toBe('Entrenador personal, Nutricionista');
  });

  it('retires the combined Personal Trainer & Nutritionist profile (#4060)', () => {
    expect(STAFF_PROFILES as readonly string[]).not.toContain('Personal Trainer & Nutritionist');
    expect(PROFILE_ROLE_MAP['Personal Trainer & Nutritionist']).toBeUndefined();
    for (const code of ['en', 'es', 'ca']) expect(staffMessages(code).profile_personal_trainer_nutritionist).toBeUndefined();
  });

  it('decides the key before translating, and reads an undeclared stored value as stored', () => {
    expect(staffProfileLabelKey('Front Desk')).toBe('profile_front_desk');
    expect(staffProfileLabelKey('Legacy Profile')).toBeNull();
    expect(staffProfileLabel('Legacy Profile', translateIn('es'))).toBe('Legacy Profile');
    expect(staffProfileLabel(null, translateIn('es'))).toBe('—');
  });

  it('keeps the translated access-role hint beside the selector and shows no Role field', () => {
    expect(pageSrc).toContain("t('access_role_hint'");
    expect(pageSrc).not.toContain("t('access_role_label')");
    expect(staffMessages('es').role_trainer_performance).toBe('Entrenador Rendimiento');
  });
});
