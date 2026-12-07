// #4015 — an active/enabled state is the same green chip everywhere and an inactive/disabled
// one the same grey chip, through the one StatusBadge; the hand-rolled status colours it
// replaced (Staff's Clerk dot, Plans' price-history text) must not come back.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StatusBadge } from '@/components/StatusBadge';

const chip = (status: string) => renderToStaticMarkup(createElement(StatusBadge, { status, label: 'x' }));

describe('#4015 status chip colours', () => {
  it('renders every active-like status as the Active green', () => {
    for (const s of ['enabled', 'available', 'published', 'applied', 'granted', 'completed', 'achieved']) {
      expect(chip(s)).toBe(chip('active'));
    }
  });

  it('renders every inactive-like status as the Inactive grey', () => {
    for (const s of ['disabled', 'not_enrolled', 'abandoned']) {
      expect(chip(s)).toBe(chip('inactive'));
    }
    expect(chip('active')).not.toBe(chip('inactive'));
  });

  it('keeps distinct semantic states distinct', () => {
    for (const s of ['pending', 'draft', 'deleted', 'expired', 'invited']) {
      expect(chip(s)).not.toBe(chip('active'));
      expect(chip(s)).not.toBe(chip('inactive'));
    }
  });

  it('draws the Staff login state and the Plans price status through StatusBadge', () => {
    const staff = readFileSync(resolve(__dirname, '../app/[locale]/staff/page.tsx'), 'utf8');
    expect(staff).not.toMatch(/clerkStatusColor/);
    const plans = readFileSync(resolve(__dirname, '../app/[locale]/plans/page.tsx'), 'utf8');
    expect(plans).toMatch(/<StatusBadge status=\{row\.status\} label=\{t\(`plans\.price_status_/);
  });
});
