import React from 'react';

/**
 * The three icons an Activity card shows beside its default center, trainer and
 * space (#1556). One stroke style in `currentColor`, so the caller's text colour
 * is the only colour they ever wear; the shapes alone tell them apart.
 */
export type ActivityMetaIconName = 'center' | 'trainer' | 'space' | 'capacity' | 'service' | 'clock' | 'calendar' | 'intensity' | 'access';

const PATHS: Record<ActivityMetaIconName, React.ReactNode> = {
  center: (
    <>
      <path d="M12 21s-6-5.4-6-10a6 6 0 0 1 12 0c0 4.6-6 10-6 10z" />
      <circle cx="12" cy="11" r="2" />
    </>
  ),
  trainer: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </>
  ),
  capacity: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20a6 6 0 0 1 12 0" />
      <path d="M16 5.5a3 3 0 0 1 0 5.5M18 20a6 6 0 0 0-3-5.2" />
    </>
  ),
  // #4373: the Members App's My Next Bookings briefcase, drawn identically so
  // a Professional Service reads the same in both apps
  // (`api/src/test/calendar-event-icons.unit.test.ts`).
  service: (
    <>
      <rect x="3" y="8" width="18" height="12" rx="2" />
      <path d="M9 8V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18" />
    </>
  ),
  // #4153: the card's Duration and Schedule.
  clock: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l3 2" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5" width="16" height="15" rx="2" />
      <path d="M4 10h16M9 3v4M15 3v4" />
    </>
  ),
  // #4608: the Calendar details popover's Intensity (a pulse line) and Booking
  // Access (a padlock), in the same single-stroke style.
  intensity: (
    <path d="M3 12h4l2-6 4 12 2-6h6" />
  ),
  access: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  space: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 10h16M10 10v10" />
    </>
  ),
};

export function ActivityMetaIcon({ name, size = 14 }: { name: ActivityMetaIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={{ display: 'block', flexShrink: 0 }}
    >
      {PATHS[name]}
    </svg>
  );
}
