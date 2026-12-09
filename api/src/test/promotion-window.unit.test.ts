// #4155 — the one spelling of a Promotion's inclusive active window.

import { describe, expect, it } from 'vitest';
import { parsePromotionDay, promotionEndedSql, promotionWindowParams, promotionWindowSql } from '../domain/promotionWindow';

describe('promotionWindow', () => {
  it('compares calendar days, never a midnight against an instant', () => {
    expect(promotionWindowSql('p')).toBe('(DATE(p.starts_at) <= UTC_DATE() AND DATE(p.ends_at) >= UTC_DATE())');
    expect(promotionWindowSql('p', '?')).toBe('(DATE(p.starts_at) <= ? AND DATE(p.ends_at) >= ?)');
    expect(promotionWindowParams('2026-12-09')).toEqual(['2026-12-09', '2026-12-09']);
    expect(promotionEndedSql('p.ends_at')).toBe('DATE(p.ends_at) < UTC_DATE()');
  });

  it('accepts only a real YYYY-MM-DD day', () => {
    expect(parsePromotionDay('2026-12-09')).toBe('2026-12-09');
    expect(parsePromotionDay('2026-02-30')).toBeNull();
    expect(parsePromotionDay('2026-12-09T10:00')).toBeNull();
    expect(parsePromotionDay(undefined)).toBeNull();
  });
});
