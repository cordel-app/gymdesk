import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { promotionEnrollmentBadgeStatus } from '../lib/promotionEnrollment';

// #3819 — the compact Promotions list shows Public / Staff Only beside the
// lifecycle status, as the compact Membership Plans list does.
const SRC = join(__dirname, '..');
const page = readFileSync(join(SRC, 'app/[locale]/promotions/page.tsx'), 'utf8');

describe('Promotion enrollment badge (#3819)', () => {
  it('reads in the Membership Plans list tones', () => {
    expect(promotionEnrollmentBadgeStatus('public')).toBe('active');
    expect(promotionEnrollmentBadgeStatus('staff_only')).toBe('paused');
    // An absent value is the column's default, Public.
    expect(promotionEnrollmentBadgeStatus(undefined)).toBe('active');
  });

  it('is a column right after Status, and the row draws it', () => {
    const status = page.indexOf("{ key: 'status', labelKey: 'col_status'");
    const enrollment = page.indexOf("{ key: 'enrollment', labelKey: 'col_enrollment'");
    expect(status).toBeGreaterThan(-1);
    expect(enrollment).toBeGreaterThan(status);
    expect(page.slice(status + 1, enrollment)).not.toContain('{ key:');
    expect(page).toContain('<div className={CELL_CLASS.enrollment}>');
  });

  it('the card shows it before the lifecycle badge, as the Plan card does', () => {
    const header = page.slice(page.indexOf('function renderCardHeader'));
    expect(header.indexOf('renderEnrollmentBadge(promo)')).toBeGreaterThan(-1);
    expect(header.indexOf('renderEnrollmentBadge(promo)'))
      .toBeLessThan(header.indexOf('<StatusBadge status={promo.lifecycle_status}'));
  });

  it('has a localized column header in every locale', () => {
    for (const locale of ['en', 'es', 'ca']) {
      const json = JSON.parse(readFileSync(join(SRC, '..', 'locales/base', `${locale}.json`), 'utf8'));
      expect(json.promotions.col_enrollment).toBe(json.plans.col_enrollment);
      expect(json.status.public).toBeTruthy();
      expect(json.status.staff_only).toBeTruthy();
    }
  });
});
