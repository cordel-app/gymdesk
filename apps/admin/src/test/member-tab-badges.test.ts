import { describe, it, expect } from 'vitest';
import { tabBadgeText, tabCountsRequest } from '@/lib/memberTabBadges';

describe('tabBadgeText (#2182)', () => {
  it('shows no badge for zero, absent or unusable counts', () => {
    expect(tabBadgeText(0)).toBeNull();
    expect(tabBadgeText(undefined)).toBeNull();
    expect(tabBadgeText(-2)).toBeNull();
    expect(tabBadgeText(Number.NaN)).toBeNull();
    expect(tabBadgeText('3')).toBeNull();
  });
  it('shows the count, capped', () => {
    expect(tabBadgeText(3)).toBe('3');
    expect(tabBadgeText(99)).toBe('99');
    expect(tabBadgeText(100)).toBe('99+');
  });
});

describe('tabCountsRequest (#4682)', () => {
  const open = new Set([7]);
  const tabs = { 7: 'payments' };

  it('asks for nothing while the active gym is unknown', () => {
    expect(tabCountsRequest(null, open, tabs).memberIds).toEqual([]);
  });
  it('asks for a card opened by URL once the gym is known', () => {
    const before = tabCountsRequest(null, open, tabs);
    const after = tabCountsRequest('1', open, tabs);
    expect(after.memberIds).toEqual([7]);
    expect(after.key).not.toBe(before.key);
  });
  it('asks again when a card opens or its tab changes, not when the gym is switched', () => {
    const { key } = tabCountsRequest('1', open, tabs);
    expect(tabCountsRequest('1', new Set([7, 8]), tabs).key).not.toBe(key);
    expect(tabCountsRequest('1', open, { 7: 'family' }).key).not.toBe(key);
    expect(tabCountsRequest('2', open, tabs).key).toBe(key);
  });
});
