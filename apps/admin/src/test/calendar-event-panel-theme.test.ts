import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  cardSurfaceStyle, destructiveActionColors, destructiveSoftActionColors, secondaryActionColors,
} from '@/components/ui';

// #4230 — the Calendar Event details panel's info card painted itself with
// `--gd-bg` instead of the Card Background, and its secondary and destructive
// actions spelled hex colours no Theme setting moved. The shared styles are
// asserted directly and the panel wiring is pinned by scanning the sources
// (apps/admin has no component-test infra).

const CAL = join(__dirname, '..', 'app', '[locale]', 'calendar');
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const read = (file: string) => stripComments(readFileSync(join(CAL, file), 'utf-8'));

describe('Calendar Event details panel theming (#4230)', () => {
  it('the info card takes the Card Background, never --gd-bg', () => {
    expect(cardSurfaceStyle.background).toContain('--gd-card-bg');
    for (const file of ['CalendarEventDetails.tsx', 'ClassSessionDetailPanel.tsx']) {
      expect(read(file)).not.toContain('--gd-bg');
    }
  });

  it('secondary actions take the Secondary Button settings, not the Input ones', () => {
    expect(secondaryActionColors.background).toContain('--gd-secondary-btn,');
    expect(secondaryActionColors.color).toContain('--gd-secondary-btn-text');
    expect(String(secondaryActionColors.border)).not.toContain('--gd-input');
  });

  it('destructive actions take the Danger Button colour (#4237; unset, Status Error)', () => {
    expect(destructiveActionColors.background).toContain('--gd-danger-btn');
    expect(destructiveSoftActionColors.color).toContain('--gd-danger-btn');
    expect(destructiveSoftActionColors.background).toContain('--gd-card-bg');
  });

  it('the session panel spells none of the old action colours', () => {
    const src = read('ClassSessionDetailPanel.tsx');
    for (const hex of ["'#f3f4f6'", "'#dc2626'", "'#fef2f2'"]) {
      expect(src).not.toContain(`background: ${hex}`);
    }
    expect(src).toContain('...secondaryActionColors');
    expect(src).toContain('...destructiveActionColors');
    expect(src).toContain('...destructiveSoftActionColors');
  });
});
