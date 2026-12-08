import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// #1880 — source assertions for the My Bookings card (the Members App has no UI test runner in CI).
const root = join(__dirname, '../../../apps/member/src');
const page = readFileSync(join(root, 'app/[locale]/schedule/page.tsx'), 'utf8');
// #3946 — the card's summary and image live in the shared booking card.
const card = readFileSync(join(root, 'components/BookingCard.tsx'), 'utf8');

describe('My Bookings cards (#1880)', () => {
  it('reuses the Calendar icons and the shared image preview', () => {
    expect(page).toContain("from '@/components/BookingCard'");
    expect(card).toContain("from './ActivityMetaIcon'");
    expect(card).toContain("from './ImagePreview'");
    for (const icon of ["'center'", "'space'", "'trainer'"]) expect(card).toContain(icon);
  });
  it('filters through the existing schedule query parameters', () => {
    for (const p of ['activity_type_id', 'center_id', 'trainer_membership_id']) expect(page).toContain(p);
  });
  it('shows the professional service indicator as an icon with an accessible label only', () => {
    expect(page).toContain('professionalService={!!s.professional_service}');
    expect(card).toMatch(/\{professionalService && \(/);
    expect(card).toContain('professional_service_required');
  });
  it('has the new keys in every locale', () => {
    for (const l of ['en', 'es', 'ca']) {
      const ms = JSON.parse(readFileSync(join(root, `../locales/base/${l}.json`), 'utf8')).member_schedule;
      for (const k of ['filter_activity', 'filter_trainer', 'professional_service_required', 'image_alt']) {
        expect(ms[k], `${l}.${k}`).toBeTruthy();
      }
      // #3926: the location filter's label is the shared `member_locations` namespace.
      const loc = JSON.parse(readFileSync(join(root, `../locales/base/${l}.json`), 'utf8')).member_locations;
      expect(loc?.label, `${l}.member_locations.label`).toBeTruthy();
    }
  });
});

// #3965 — Home's My Next Booking showed `Booked` twice: the status pill in the
// card header and the service row's chip. Only the header pill remains there;
// My Bookings keeps the chip beside the booked service.
describe('My Next Booking shows one Booked chip (#3965)', () => {
  const home = readFileSync(join(root, 'app/[locale]/page.tsx'), 'utf8');
  const servicesList = readFileSync(join(root, 'components/EventServicesList.tsx'), 'utf8');
  const callOf = (src: string) => {
    const start = src.indexOf('<EventServicesList\n');
    return src.slice(start, src.indexOf('/>', start));
  };

  it('Home keeps the header status pill and switches the service row chip off', () => {
    expect(home).toContain("<span style={bookingCardStyles.pillBooked}>{t(nextBooking.my_booking_status === 'pre_booked' ? 'member_schedule.status_pre_booked' : 'member_schedule.status_booked')}</span>");
    expect(callOf(home)).toContain('showBookedChip={false}');
    // The service itself (image, name, places) is still listed.
    expect(callOf(home)).toContain('services={nextBooking.professional_services}');
  });

  it('the chip is drawn only when the caller leaves it on, and My Bookings does', () => {
    expect(servicesList).toContain('bookedId != null && showBookedChip &&');
    expect(servicesList).toContain('showBookedChip = true');
    expect(callOf(page)).not.toContain('showBookedChip');
  });
});
