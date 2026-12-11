// #4279 — Home's rearrangeable cards: default order, stored order read-back,
// a drag over the visible cards, and the drag handle's label in every locale.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  DEFAULT_HOME_CARD_ORDER, HOME_CARD_KEYS, applyVisibleOrder, homeCardId, homeCardKeyOf, homeCardOrderStorageKey, resolveHomeCardOrder,
} from '@/lib/homeCardOrder';

describe('default order', () => {
  it('puts Merchandise between Today\'s classes and Latest members', () => {
    const order = [...DEFAULT_HOME_CARD_ORDER];
    expect(order.slice(-3)).toEqual(['classes', 'merchandise', 'latest_members']);
  });
});

describe('resolveHomeCardOrder', () => {
  it('reads nothing as the default order', () => {
    expect(resolveHomeCardOrder(null)).toEqual([...DEFAULT_HOME_CARD_ORDER]);
    expect(resolveHomeCardOrder('garbage')).toEqual([...DEFAULT_HOME_CARD_ORDER]);
  });
  it('keeps a stored order and drops unknown and repeated entries', () => {
    const stored = ['latest_members', 'nope', 'tasks', 'latest_members', 'classes', 'merchandise', 'pending_payments', 'unpaid_mandatory'];
    expect(resolveHomeCardOrder(stored)).toEqual(['latest_members', 'tasks', 'classes', 'merchandise', 'pending_payments', 'unpaid_mandatory']);
  });
  it('places a card the stored order does not name after its default predecessor', () => {
    expect(resolveHomeCardOrder(['latest_members', 'classes', 'tasks', 'pending_payments', 'unpaid_mandatory']))
      .toEqual(['latest_members', 'classes', 'merchandise', 'tasks', 'pending_payments', 'unpaid_mandatory']);
  });
});

describe('applyVisibleOrder', () => {
  it('reorders the visible cards in their own slots and leaves a hidden card where it was', () => {
    const full = [...DEFAULT_HOME_CARD_ORDER];
    // pending_payments and unpaid_mandatory are hidden for this role.
    expect(applyVisibleOrder(full, ['latest_members', 'tasks', 'classes', 'merchandise']))
      .toEqual(['latest_members', 'pending_payments', 'unpaid_mandatory', 'tasks', 'classes', 'merchandise']);
  });
});

describe('ids and storage key', () => {
  it('round-trips a card through its numeric drag id', () => {
    for (const key of HOME_CARD_KEYS) expect(homeCardKeyOf(homeCardId(key))).toBe(key);
    expect(homeCardKeyOf(99)).toBeNull();
  });
  it('is per user and per gym', () => {
    expect(homeCardOrderStorageKey('user_1', 7)).not.toBe(homeCardOrderStorageKey('user_1', 8));
    expect(homeCardOrderStorageKey('user_1', 7)).not.toBe(homeCardOrderStorageKey('user_2', 7));
  });
});

describe('locale', () => {
  it('labels the drag handle in every language', () => {
    for (const l of ['en', 'es', 'ca']) {
      const msgs = JSON.parse(readFileSync(join(__dirname, '..', '..', 'locales', 'base', `${l}.json`), 'utf-8'));
      expect(typeof msgs.home.card_drag_handle).toBe('string');
    }
  });
});
