// #1893 — My Bookings is two tabs over the two lists the API already splits
// (`/me/schedule` upcoming, `/me/activity-history` past). Pure: no React.

export const BOOKINGS_TABS = ['upcoming', 'past'] as const;
/** #1983: how far ahead the Upcoming tab reads; its label (`upcoming_section`) says the same number. */
export const UPCOMING_WINDOW_DAYS = 7;
export type BookingsTab = (typeof BOOKINGS_TABS)[number];

/**
 * The tab an arrow key moves to, wrapping at either end. #3731 stage 4: `tabs`
 * is the strip actually shown (a tab whose flag is off is not in it).
 */
export function bookingsTabAfter(current: BookingsTab, step: 1 | -1, tabs: readonly BookingsTab[] = BOOKINGS_TABS): BookingsTab {
  if (tabs.length === 0) return current;
  const i = Math.max(0, tabs.indexOf(current));
  return tabs[(i + step + tabs.length) % tabs.length];
}
