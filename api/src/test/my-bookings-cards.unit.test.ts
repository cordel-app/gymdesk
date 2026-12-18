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

// #4619 — the collapsed My Bookings card: no Professional Services heading, the
// booking's status as a chip over the image, one colour per status, and the
// name's initials when the event has no picture.
describe('My Bookings collapsed card (#4619)', () => {
  it('gives each booking status its own tone within a tab', async () => {
    const { upcomingBookingChip, pastBookingChip } = await import('../../../apps/member/src/lib/bookingStatusChip');
    const upcoming = ['booked', 'pre_booked', 'waitlisted'].map((s) => upcomingBookingChip(s)!.tone);
    expect(new Set(upcoming).size).toBe(3);
    const past = [
      { booking_status: 'cancelled' },
      { booking_status: 'booked', attendance_status: 'present' },
      { booking_status: 'booked', attendance_status: 'absent' },
      { booking_status: 'booked', attendance_status: null },
    ].map((i) => pastBookingChip(i).tone);
    expect(new Set(past).size).toBe(4);
    // A cancelled booking reads cancelled whatever attendance says.
    expect(pastBookingChip({ booking_status: 'cancelled', attendance_status: 'present' }).labelKey).toBe('past_status_cancelled');
  });

  it('draws no chip when the member holds no booking on the event', async () => {
    const { upcomingBookingChip } = await import('../../../apps/member/src/lib/bookingStatusChip');
    for (const s of [null, undefined, '', 'cancelled']) expect(upcomingBookingChip(s)).toBeNull();
  });

  it('every chip label exists in every locale', async () => {
    const { upcomingBookingChip, pastBookingChip } = await import('../../../apps/member/src/lib/bookingStatusChip');
    const keys = [
      ...['booked', 'pre_booked', 'waitlisted'].map((s) => upcomingBookingChip(s)!.labelKey),
      ...[{ booking_status: 'cancelled' }, { attendance_status: 'present' }, { attendance_status: 'absent' }, {}].map((i) => pastBookingChip(i).labelKey),
    ];
    for (const l of ['en', 'es', 'ca']) {
      const ms = JSON.parse(readFileSync(join(root, `../locales/base/${l}.json`), 'utf8')).member_schedule;
      for (const k of keys) expect(ms[k], `${l}.${k}`).toBeTruthy();
    }
  });

  it('drops the collapsed Professional Services heading and puts the status over the image', () => {
    expect(page).not.toContain('<EventServicesList collapsed');
    expect(page.match(/fallbackName=/g)?.length).toBe(2);
    expect(page.match(/statusChip=/g)?.length).toBe(2);
    expect(card).toContain("position: 'absolute', left: 6, bottom: 6");
    expect(card).toContain('avatarInitials(fallbackName)');
  });

  it('Home\'s My Next Booking keeps its card unchanged', () => {
    const home = readFileSync(join(root, 'app/[locale]/page.tsx'), 'utf8');
    expect(home).not.toContain('fallbackName=');
    expect(home).not.toContain('statusChip=');
  });
});
