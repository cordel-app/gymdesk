import React from 'react';

/**
 * The center / space / trainer icons Activity cards use in the Admin app
 * (#1556), duplicated here because the two apps share no frontend module
 * (#1637). `currentColor` only, so the caller's text colour is the one colour.
 */
export type ActivityMetaIconName = 'center' | 'trainer' | 'space' | 'service' | 'status' | 'attendees' | 'waitlist' | 'calendar' | 'intensity';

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
  // #4879 — the Admin's Intensity pulse line.
  intensity: (
    <path d="M3 12h4l2-6 4 12 2-6h6" />
  ),
  // #1880 — a briefcase: the activity needs a professional service.
  service: (
    <>
      <rect x="3" y="8" width="18" height="12" rx="2" />
      <path d="M9 8V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18" />
    </>
  ),
  // #2476 - booking status (a check in a circle), attendees (two people), waiting list (a clock).
  status: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M8.5 12.5l2.5 2.5 4.5-5" />
    </>
  ),
  attendees: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.5M18 14.5a6 6 0 0 1 3 5.5" />
    </>
  ),
  waitlist: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  // #3245 - a calendar page: the Home's "No upcoming bookings" empty state.
  calendar: (
    <>
      <rect x="4" y="5" width="16" height="15" rx="2" />
      <path d="M4 10h16M8 3v4M16 3v4" />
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
