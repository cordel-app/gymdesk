import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { statusColors, themedStatusColors } from '@/components/StatusBadge';

// #4454 — Cordel → Payment Providers read its deployment panel, list, forms,
// Details modal, warning and Default badge in fixed light-theme hexes, which
// were dim or unreadable on a dark Theme. Every colour of the page is the
// Theme's now: a literal may survive only as the fallback of a `var(--gd-…)`.

const PAGE = 'src/app/[locale]/cordel/payment-providers/page.tsx';

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
}

describe('Cordel → Payment Providers follows the active Theme (#4454)', () => {
  const src = stripComments(readFileSync(join(process.cwd(), PAGE), 'utf8'));

  it('spells no colour outside a theme variable\'s fallback', () => {
    const stripped = src.replace(/var\(--gd-[a-z0-9-]+,\s*[^)]*\)/g, '');
    expect(stripped.match(/'#[0-9a-fA-F]{3,8}'|rgba?\(/g) ?? []).toEqual([]);
  });

  it('draws its Cancel buttons as the secondary button and its badges in the themed palette', () => {
    expect(src).not.toMatch(/btnSmall\('#/);
    expect(src).toContain('style={secondaryBtnSmall}');
    expect(src.match(/<StatusBadge themed /g)?.length).toBe(2);
    expect(src.match(/style=\{themedCheckboxStyle\}/g)?.length).toBe(2);
  });
});

describe('StatusBadge themed variant (#4454)', () => {
  it('keeps each status\'s semantic tone in the Theme\'s status colours', () => {
    expect(themedStatusColors('active').fg).toContain('--gd-status-success');
    expect(themedStatusColors('paused').fg).toContain('--gd-status-warning');
    expect(themedStatusColors('failed').fg).toContain('--gd-status-error');
    expect(themedStatusColors('invited').fg).toContain('--gd-status-info');
    expect(themedStatusColors('inactive').fg).toContain('--gd-text-muted');
    expect(themedStatusColors('active').bg).toContain('--gd-card-bg');
  });

  it('leaves the default palette every other screen uses untouched', () => {
    expect(statusColors('active')).toEqual({ bg: '#e6f6ec', fg: '#1e7e40' });
    expect(statusColors('inactive')).toEqual({ bg: '#f0f0f0', fg: '#666666' });
  });
});
