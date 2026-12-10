import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGymLocalizationInput, DEFAULT_GYM_LOCALIZATION } from '../domain/gymLocalization';
import { newMemberPreferredLocale } from '../domain/memberPreferredLocale';

describe('parseGymLocalizationInput (#1246)', () => {
  it('keeps everything when nothing is mentioned', () => {
    expect(parseGymLocalizationInput({})).toEqual({ ok: true, changes: {} });
  });
  it('accepts the defaults', () => {
    expect(parseGymLocalizationInput(DEFAULT_GYM_LOCALIZATION)).toMatchObject({ ok: true });
  });
  it('accepts only EUR as currency', () => {
    expect(parseGymLocalizationInput({ currency: 'USD' })).toMatchObject({ ok: false });
  });
  it('refuses unknown zone, format, number format and weekday without coercing', () => {
    for (const body of [
      { time_zone: 'Mars/Base' }, { date_format: 'YY-MM-DD' }, { time_format: '36h' },
      { number_format: 'x' }, { first_day_of_week: 7 }, { first_day_of_week: '1' },
    ]) expect(parseGymLocalizationInput(body)).toMatchObject({ ok: false });
  });
  it('accepts a valid change', () => {
    expect(parseGymLocalizationInput({ time_zone: 'Europe/London', first_day_of_week: 0, date_format: 'YYYY-MM-DD' }))
      .toEqual({ ok: true, changes: { time_zone: 'Europe/London', first_day_of_week: 0, date_format: 'YYYY-MM-DD' } });
  });
});

describe('Default Language for new members (#4218)', () => {
  it('sets a supported locale as the allowlist string, clears on null or blank, keeps when absent', () => {
    expect(parseGymLocalizationInput({ default_member_locale: 'es-ES' })).toEqual({ ok: true, changes: { default_member_locale: 'es' } });
    expect(parseGymLocalizationInput({ default_member_locale: null })).toEqual({ ok: true, changes: { default_member_locale: null } });
    expect(parseGymLocalizationInput({ default_member_locale: '' })).toEqual({ ok: true, changes: { default_member_locale: null } });
    expect(parseGymLocalizationInput({})).toEqual({ ok: true, changes: {} });
  });
  it('refuses an unsupported language without coercing', () => {
    expect(parseGymLocalizationInput({ default_member_locale: 'fr' })).toMatchObject({ ok: false });
    expect(parseGymLocalizationInput({ default_member_locale: 3 })).toMatchObject({ ok: false });
  });
  it('a new member takes an explicit language first, then the gym default, else none', () => {
    const ca = 'ca' as Parameters<typeof newMemberPreferredLocale>[1];
    expect(newMemberPreferredLocale({ preferred_locale: 'en' }, ca)).toEqual({ locale: 'en' });
    expect(newMemberPreferredLocale({}, ca)).toEqual({ locale: 'ca' });
    expect(newMemberPreferredLocale({ preferred_locale: null }, ca)).toEqual({ locale: 'ca' });
    expect(newMemberPreferredLocale({}, null)).toEqual({ locale: null });
    expect(newMemberPreferredLocale({ preferred_locale: 'fr' }, ca)).toMatchObject({ error: expect.any(String) });
  });
});

describe('gymFormat (#1246): the two apps carry the same formatter', () => {
  it('is identical apart from the header comment', () => {
    const root = join(__dirname, '..', '..', '..', 'apps');
    const body = (app: string) =>
      readFileSync(join(root, app, 'src/lib/gymFormat.ts'), 'utf8').split('\n').filter((l) => !l.startsWith('//')).join('\n');
    expect(body('member')).toBe(body('admin'));
  });
});
