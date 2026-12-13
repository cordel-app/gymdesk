import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4369 — the Members App dashboard's My Next Bookings card does not draw the
// event description on the card itself (it made the card tall and pushed the
// booking details down). The description stays reachable in the image preview
// and the booking detail dialog.
//
// In the API suite for #1009's reason: CI runs `npm test` in `api/` only.

const HOME_PATH = join(__dirname, '..', '..', '..', 'apps', 'member', 'src', 'app', '[locale]', 'page.tsx');
const homeSrc = readFileSync(HOME_PATH, 'utf-8');

/** The `<BookingCardSummary …>` opening tag of the next-booking card. */
function nextBookingSummaryTag(): string {
  const start = homeSrc.indexOf('<BookingCardSummary');
  expect(start).toBeGreaterThan(-1);
  const end = homeSrc.indexOf('>\n', homeSrc.indexOf('status={', start));
  return homeSrc.slice(start, end);
}

describe('My Next Bookings card (#4369)', () => {
  it('passes no description to the card summary', () => {
    expect(nextBookingSummaryTag()).not.toMatch(/\bdescription=/);
  });

  it('keeps the description in the image preview and the detail dialog', () => {
    expect(homeSrc).toMatch(/<BookingCardImage[\s\S]*?description=\{nextBooking\.class_type_description/);
    expect(homeSrc).toMatch(/<BookingDetailDialog[\s\S]*?description: nextBooking\.class_type_description/);
  });
});
