// #4362 stage 2 — the fallback a Membership Plan's Name and Description are shown by when the
// base (English) column is empty: English, else the first language with text alphabetically.
import { describe, expect, it } from 'vitest';
import { planDisplayName, planFallbackName, planNameSql, snapshotPlanNameSql } from '../domain/planDisplayName';

describe('planFallbackName', () => {
  it('is English when English has a name', () => {
    expect(planFallbackName('Unlimited', { es: 'Ilimitado', ca: 'Il·limitat' })).toBe('Unlimited');
  });
  it('is the first language alphabetically when English is empty', () => {
    expect(planFallbackName('', { es: 'Ilimitado', ca: 'Il·limitat' })).toBe('Il·limitat');
    expect(planFallbackName('  ', { es: 'Ilimitado', ca: '' })).toBe('Ilimitado');
  });
  it('is null when no language has a name', () => {
    expect(planFallbackName('', { es: ' ', ca: null })).toBeNull();
  });
});

describe('planDisplayName', () => {
  it("is the viewer's language first", () => {
    expect(planDisplayName('Unlimited', { es: 'Ilimitado' }, 'es')).toBe('Ilimitado');
  });
  it("falls back when the viewer's language is empty", () => {
    expect(planDisplayName('', { es: 'Ilimitado', ca: 'Il·limitat' }, 'en')).toBe('Il·limitat');
    expect(planDisplayName('Unlimited', { ca: '' }, 'ca')).toBe('Unlimited');
  });
});

describe('the SQL spelling', () => {
  it('orders the translations by locale and reads NULL for a missing row', () => {
    expect(planNameSql('p')).toContain('ORDER BY pdn_t.locale');
    expect(planNameSql('p')).toContain('p.id IS NULL');
    expect(snapshotPlanNameSql('s')).toContain('plan_snapshot_translations');
  });
});
