import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// #4879 — a calendar event's intensity is the same flame scale in both apps.
// Source assertions in the API suite, because CI runs these on every PR; what
// the scale renders is asserted in each app's own suite.
const repo = join(__dirname, '../../..');
const read = (p: string) => readFileSync(join(repo, p), 'utf8');

describe('IntensityFlames', () => {
  it.each(['components/IntensityFlames.tsx', 'lib/eventIntensity.ts'])('%s is identical in both apps', (file) => {
    expect(read(`apps/admin/src/${file}`)).toBe(read(`apps/member/src/${file}`));
  });

  it.each([
    ['Admin event details popover', 'apps/admin/src/app/[locale]/calendar/EventDayDetailsModal.tsx', 1],
    ['Admin occurrence panel', 'apps/admin/src/app/[locale]/calendar/ClassSessionDetailPanel.tsx', 1],
    ['Admin standalone event panel', 'apps/admin/src/app/[locale]/calendar/EventDetailsPanel.tsx', 1],
    ['Members App Calendar: the event box and its sheet', 'apps/member/src/app/[locale]/calendar/page.tsx', 2],
    ['Members App My Bookings: the past card', 'apps/member/src/app/[locale]/schedule/page.tsx', 1],
    ['Members App booking card', 'apps/member/src/components/BookingCard.tsx', 1],
    ['Members App booking detail', 'apps/member/src/components/BookingDetailDialog.tsx', 1],
  ])('%s draws it', (_name, file, times) => {
    expect(read(file).split('<IntensityFlames').length - 1).toBe(times);
  });

  it('My Bookings hands the event its intensity to the shared booking card', () => {
    expect(read('apps/member/src/app/[locale]/schedule/page.tsx')).toContain('intensity: s.intensity_level');
  });
});
