import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { UNREAD_BADGE_CAP, unreadBadgeLabel } from '../../../apps/member/src/lib/unreadAlertBadge';

// #3805 — the Members App bell shows the unread-alert count in a small badge.
// In the API suite for #1009's reason: CI runs `npm test` in `api/` only.

const MEMBER = join(__dirname, '..', '..', '..', 'apps', 'member');
const source = (...parts: string[]) => readFileSync(join(MEMBER, ...parts), 'utf-8');

describe('#3805 unreadBadgeLabel', () => {
  it('shows no badge at zero', () => {
    expect(unreadBadgeLabel(0)).toBeNull();
  });

  it('shows no badge for a value that is not a usable count', () => {
    expect(unreadBadgeLabel(null)).toBeNull();
    expect(unreadBadgeLabel(undefined)).toBeNull();
    expect(unreadBadgeLabel(-3)).toBeNull();
    expect(unreadBadgeLabel(Number.NaN)).toBeNull();
  });

  it('shows one, and several, as the number', () => {
    expect(unreadBadgeLabel(1)).toBe('1');
    expect(unreadBadgeLabel(7)).toBe('7');
    expect(unreadBadgeLabel(UNREAD_BADGE_CAP)).toBe('99');
  });

  it('caps a high count at 99+', () => {
    expect(unreadBadgeLabel(100)).toBe('99+');
    expect(unreadBadgeLabel(4321)).toBe('99+');
  });
});

describe('#3805 the bell renders it', () => {
  const topBar = source('src', 'components', 'TopBar.tsx');

  it('draws the label from the one helper, in the shared badge style', () => {
    expect(topBar).toContain('unreadBadgeLabel(unreadNotifications)');
    expect(topBar).toContain('style={unreadBadgeStyle}');
  });

  it('names the count to a screen reader in every locale', () => {
    for (const locale of ['en', 'es', 'ca']) {
      const messages = JSON.parse(source('locales', 'base', `${locale}.json`));
      expect(messages.nav.alerts_unread).toMatch(/\{count, plural/);
    }
  });
});
