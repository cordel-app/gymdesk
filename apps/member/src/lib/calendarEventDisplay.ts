/**
 * #976 — what a calendar event in the Members app looks like, and what it says
 * about *this* member.
 *
 * Two concepts the ticket insists on keeping apart:
 *
 *   • The **event's** colour is the event's own property. It is the same for
 *     every member, and it never encodes anybody's booking state. Before this
 *     ticket the member calendar painted the box from `availability_state` —
 *     yellow for "you are waitlisted", orange for "a waitlist you could join",
 *     green for "you are booked" — so the same class was a different colour
 *     for two members standing next to each other.
 *   • The **member's** relationship with the event (booked, waitlisted,
 *     completed) is text, never a hue.
 *
 * Everything here is pure: it resolves locale *keys* and plain style objects,
 * never calls `t()` and renders no JSX, so both halves of the decision can be
 * asserted directly (`apps/member/src/test/calendar-event-display.test.ts`).
 *
 * The admin calendar is deliberately untouched (#976's own scope note): its
 * events take the theme's Calendar event tokens and carry their status in a
 * pill badge (#559 stage 3).
 */

import type { StatusTone } from './memberChrome';

/**
 * #4098: the member's own booking status on an occurrence. `pre_booked` is a
 * reservation staff made for a recurring slot before its credit arrived: it holds
 * the place as `booked` does and reads *Pre-booked*.
 */
export type MemberBookingStatus = 'booked' | 'pre_booked' | 'waitlisted' | null;

/** Whether the member's own booking holds a place (Booked or Pre-booked). */
export function holdsPlace(status: string | null | undefined): boolean {
  return status === 'booked' || status === 'pre_booked';
}

export interface MemberEventDisplayInput {
  /** `COALESCE(calendar_events.color, activity_types.color)` from `GET /me/schedule`. */
  color: string | null;
  /** The occurrence's own lifecycle, derived server-side from its times. */
  status: 'scheduled' | 'running' | 'completed' | 'cancelled';
  my_booking_status: MemberBookingStatus;
  my_waitlist_position: number | null;
  waitlist_count: number;
}

/** A locale key plus its interpolation values — resolved by the page, not here. */
export interface MemberEventStatusLine {
  key: string;
  values: Record<string, string | number>;
}

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * The colour the event box is painted with, or `null` for "the theme's".
 *
 * `null` is not a failure: an event whose Activity Type never got a colour has
 * no colour configured, and the right answer is the gym's own
 * `calendarEventBackground` token (#559 stage 2) rather than a hue this module
 * invents. Returning `null` is what lets the caller leave FullCalendar's
 * inline style off entirely, so the themed base shows through.
 *
 * A stored value that is not a hex colour is treated the same way: the column
 * is a plain `VARCHAR(7)` with no CHECK, and an unusable value reaching an
 * inline style would drop the declaration and leave the box transparent —
 * `calendarVarValue()` reasons about exactly this case for the tokens (#559
 * stage 4).
 */
export function eventBackgroundColor(session: Pick<MemberEventDisplayInput, 'color'>): string | null {
  const raw = (session.color ?? '').trim();
  return HEX_RE.test(raw) ? raw : null;
}

/** The two foregrounds on offer — the app's own text colour, and white. */
export const EVENT_TEXT_COLORS = { dark: '#111827', light: '#ffffff' } as const;

/**
 * A foreground that reads against an arbitrary configured colour.
 *
 * The theme's `calendarEventText` is chosen against the theme's *own* event
 * background, so it cannot be trusted over a per-event hue a gym picked for a
 * different reason — hence this, for the inline case only; an event with no
 * colour configured keeps the token (`eventBackgroundColor()` answers `null`
 * and the caller sets no inline style).
 *
 * It scores both candidates with the WCAG 2.1 contrast formula — the same one
 * `apps/admin/src/lib/calendarContrast.ts` scores theme pairs with — and takes
 * the better of the two, rather than comparing the background against a fixed
 * luminance threshold: that threshold is derived for pure black, and the dark
 * candidate here is the app's `#111827`, which is not it. Only those two
 * colours are ever returned, so no new hue enters the palette.
 */
export function readableEventTextColor(background: string): string {
  const bg = relativeLuminance(background);
  if (bg == null) return EVENT_TEXT_COLORS.light;
  const dark = relativeLuminance(EVENT_TEXT_COLORS.dark) ?? 0;
  const light = relativeLuminance(EVENT_TEXT_COLORS.light) ?? 1;
  return contrastRatio(bg, dark) >= contrastRatio(bg, light)
    ? EVENT_TEXT_COLORS.dark
    : EVENT_TEXT_COLORS.light;
}

/**
 * #4358 — the share of the calendar surface laid over a coloured event's body.
 *
 * `CALENDAR_THEME_CSS` paints `.gd-event-colored` with the event's own colour
 * and then a `color-mix(… var(--gd-calendar-surface-bg) 88%, transparent)`
 * sheet over its padding box, keeping the configured colour only on the 4px
 * left accent. So what the member reads the text against is that composite,
 * never the configured colour itself; this constant is the CSS's 88%, and
 * `calendar-event-display.test.ts` fails if the two drift.
 */
export const EVENT_SURFACE_OVERLAY_PERCENT = 88;

/** The calendar surface's own fallback, as `CALENDAR_THEME_CSS` declares it. */
export const DEFAULT_CALENDAR_SURFACE = '#ffffff';

/**
 * The interior background a coloured event is actually rendered with: the
 * calendar surface at `EVENT_SURFACE_OVERLAY_PERCENT` composited over the
 * event's configured colour, in sRGB as the browser composites it. An unusable
 * surface value falls back to the CSS's own fallback (`#ffffff`), and an
 * unusable event colour answers the surface alone.
 */
export function eventInteriorBackground(eventColor: string, surface: string | null | undefined): string {
  const top = parseColor(surface ?? '') ?? (parseColor(DEFAULT_CALENDAR_SURFACE) as [number, number, number]);
  const base = parseColor(eventColor);
  const a = EVENT_SURFACE_OVERLAY_PERCENT / 100;
  const mixed = base ? top.map((c, i) => c * a + base[i] * (1 - a)) : top;
  return '#' + mixed.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('');
}

/**
 * The foreground for a coloured event, scored against the interior it is
 * rendered with (`eventInteriorBackground()`), never against the configured
 * colour, which only paints the accent border.
 */
export function coloredEventTextColor(eventColor: string, surface: string | null | undefined): string {
  return readableEventTextColor(eventInteriorBackground(eventColor, surface));
}

/**
 * A calendar surface value as a theme writes it: a hex colour, or the
 * `rgb()`/`rgba()` form a computed style may report (alpha ignored, since the
 * surface is opaque by design). Anything else is `null`.
 */
function parseColor(value: string): [number, number, number] | null {
  const hex = parseHex(value);
  if (hex) return hex;
  const m = value.trim().match(/^rgba?\(\s*(\d{1,3})\s*[ ,]\s*(\d{1,3})\s*[ ,]\s*(\d{1,3})/i);
  if (!m) return null;
  const rgb = [m[1], m[2], m[3]].map((n) => Number(n));
  if (rgb.some((n) => n > 255)) return null;
  return rgb.map((n) => n / 255) as [number, number, number];
}

function contrastRatio(a: number, b: number): number {
  const [hi, lo] = a >= b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

function relativeLuminance(hex: string): number | null {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map(channelLuminance);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function parseHex(hex: string): [number, number, number] | null {
  const raw = hex.trim();
  if (!HEX_RE.test(raw)) return null;
  const h = raw.slice(1);
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [
    parseInt(full.slice(0, 2), 16) / 255,
    parseInt(full.slice(2, 4), 16) / 255,
    parseInt(full.slice(4, 6), 16) / 255,
  ];
}

function channelLuminance(c: number): number {
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * The member's own status line, or `null` for "say nothing".
 *
 * `null` is the ticket's §2/§6 requirement and the reason this is a function
 * rather than a lookup table: a past event the member never booked reads as an
 * ordinary past event, with no `Not used`, no `Cancelled` and no `Past due`.
 * Those are the slot's operational states and are none of the member's
 * business — only a member who *has* a booking is told anything.
 *
 * The waitlist total rides along only while the waitlist is still something
 * that can move (§4): "Booked · 3 waiting" is information, "Completed · 3
 * waiting" is noise about a class that already happened.
 */
export function memberEventStatusLine(session: MemberEventDisplayInput): MemberEventStatusLine | null {
  const waiting = Number.isFinite(session.waitlist_count) ? Math.max(0, Math.trunc(session.waitlist_count)) : 0;
  const live = session.status === 'scheduled' || session.status === 'running';
  const withTotal = live && waiting > 0;

  if (session.my_booking_status === 'waitlisted') {
    const position = session.my_waitlist_position;
    if (position == null) {
      // A waitlisted booking with no stored position: report the standing
      // without inventing a number for it.
      return withTotal
        ? { key: 'event_status_waitlist_waiting', values: { waiting } }
        : { key: 'event_status_waitlist', values: {} };
    }
    return withTotal
      ? { key: 'event_status_waitlist_position_waiting', values: { position, waiting } }
      : { key: 'event_status_waitlist_position', values: { position } };
  }

  if (holdsPlace(session.my_booking_status)) {
    // `completed` and `running` are derived server-side from the occurrence's
    // own times, so a member who attended a finished class reads "Completed"
    // with no attendance bookkeeping. `cancelled` is unreachable through
    // `GET /me/schedule` today (it only returns `status = 'scheduled'` rows),
    // but it is answered rather than ignored: a cancelled class the member
    // holds a booking for is the one cancellation that *is* theirs to know
    // (§7), and a future widening of that filter must not label it "Booked".
    if (session.status === 'completed') return { key: 'event_status_completed', values: {} };
    if (session.status === 'cancelled') return { key: 'event_status_cancelled', values: {} };
    const stem = session.my_booking_status === 'pre_booked' ? 'event_status_pre_booked' : 'event_status_booked';
    return withTotal
      ? { key: `${stem}_waiting`, values: { waiting } }
      : { key: stem, values: {} };
  }

  return null;
}

/**
 * The chip the status line sits in.
 *
 * It declares no hue of its own (§11 — "do not introduce new
 * purple/lilac/orange/yellow colors specifically for booking states"): the
 * text is inherited from the event box, and the fill is a neutral 22% black,
 * which only ever darkens whatever the box is painted with. So it reads over a
 * colour the gym configured and over the theme's own event background alike,
 * without this module having to know which of the two it is sitting on.
 */
/**
 * #981 — who delivers this occurrence and where, for the event box itself.
 *
 * `GET /me/schedule` projects `trainer_name` and `space_name` by joining
 * `ce.trainer_membership_id` / `ce.space_id`, so these are the **occurrence's**
 * own values (§3): an event retargeted away from its Activity Type's defaults
 * reads as *Jane Smith · Studio 2*, never as the Activity's *John Smith ·
 * Studio 1*. Nothing here reads an Activity Type default and no caller may
 * pass one in as a fallback.
 *
 * A blank, whitespace or null name resolves to `null`, and `null` means the
 * caller renders nothing for it (§6) — no `N/A`, no `Unknown`, no
 * `Not assigned`. That is also why the line is composed here rather than by
 * the page joining two fields with `·`: a trailing separator is exactly the
 * empty placeholder the ticket forbids.
 *
 * It is text and only text (§8): the box stays painted with the event's own
 * configured colour (`eventBackgroundColor()` above), and neither a trainer
 * nor a space may become a hue.
 */
export interface MemberEventMetaSource {
  trainer_name?: string | null;
  space_name?: string | null;
}

export interface MemberEventMeta {
  trainer: string | null;
  space: string | null;
}

/** `' · '` — the separator the member event window already uses for these. */
export const MEMBER_META_SEPARATOR = ' · ';

function cleanName(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function memberEventMeta(session: MemberEventMetaSource): MemberEventMeta {
  return { trainer: cleanName(session.trainer_name), space: cleanName(session.space_name) };
}

/**
 * One compact `Trainer · Space` line, or `null` when the occurrence has
 * neither.
 *
 * Compact in both the Day and the Week view, unlike the Admin calendar's Day
 * view: §5's own example is `Jane Smith · Studio 2` on a single line, and the
 * Members app is phone-first, so even a full-width day column is narrow enough
 * that a second line costs height the event may not have.
 */
export function memberEventMetaLine(session: MemberEventMetaSource): string | null {
  const { trainer, space } = memberEventMeta(session);
  const parts = [trainer, space].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join(MEMBER_META_SEPARATOR) : null;
}

/**
 * #4373 — the trainer and the space as icon-labelled items, in the order the
 * event box draws them, each naming one of `ActivityMetaIcon`'s shapes (the
 * icons My Next Bookings already uses). A missing value is no item, so no
 * icon is drawn beside an empty name.
 */
export type MemberEventMetaIcon = 'trainer' | 'space';

export interface MemberEventMetaItem {
  icon: MemberEventMetaIcon;
  text: string;
}

export function memberEventMetaItems(
  session: MemberEventMetaSource,
  options: { trainerOnly?: boolean } = {},
): MemberEventMetaItem[] {
  const { trainer, space } = memberEventMeta(session);
  const items: MemberEventMetaItem[] = [];
  if (trainer) items.push({ icon: 'trainer', text: trainer });
  if (space && !options.trainerOnly) items.push({ icon: 'space', text: space });
  return items;
}

export const EVENT_STATUS_CHIP_STYLE = {
  background: 'rgba(0,0,0,0.22)',
  color: 'inherit',
  borderRadius: 999,
  padding: '0 6px',
  fontWeight: 700,
  display: 'inline-block',
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
} as const;

/** A chip for the event detail: a locale key (page namespace) plus the tone it reads in. */
export interface MemberStatusChip {
  key: string;
  tone: StatusTone;
}

/** #1669 — the event's own status chip; independent of the member's. */
export function eventStatusChip(status: MemberEventDisplayInput['status']): MemberStatusChip {
  const tone: StatusTone =
    status === 'completed' ? 'success' : status === 'cancelled' ? 'error' : status === 'running' ? 'warning' : 'info';
  return { key: `status_${status}`, tone };
}

/**
 * #1669 — the member's own status chip, or `null` for an event they hold no
 * booking on. Its tone follows its own status, never the event's.
 */
export function memberStatusChip(session: {
  my_booking_status: MemberBookingStatus;
  my_attendance_status?: 'pending' | 'present' | 'absent' | null;
  status: MemberEventDisplayInput['status'];
}): MemberStatusChip | null {
  if (session.my_booking_status === 'waitlisted') return { key: 'event_status_waitlist', tone: 'warning' };
  if (!holdsPlace(session.my_booking_status)) return null;
  if (session.status === 'cancelled') return { key: 'status_cancelled', tone: 'error' };
  if (session.my_attendance_status === 'present') return { key: 'my_attendance_present', tone: 'success' };
  if (session.my_attendance_status === 'absent') return { key: 'my_attendance_absent', tone: 'error' };
  return { key: session.my_booking_status === 'pre_booked' ? 'event_status_pre_booked' : 'event_status_booked', tone: 'info' };
}

// ── #2903: what the event box says about places ─────────────────────────────
//
// An occurrence that accepts Professional Services has one capacity per
// service (#2499: the service's own maximum, capped by the event), and the
// places booked and left are counted per service from the bookings that name
// it. The Activity's standard capacity (`effective_capacity`) is the answer
// only for an occurrence that accepts no service: it is never shown as a
// substitute for a service's own, and the services are never summed into one.

export interface MemberEventOccupancyService {
  name: string;
  capacity: number;
  occupied?: number | null;
}

export interface MemberEventOccupancySource {
  booked_count: number;
  effective_capacity: number;
  professional_services?: readonly MemberEventOccupancyService[] | null;
}

/** One `booked/capacity` reading; `name` is set only when the event has more than one to tell apart. */
export interface MemberEventOccupancy {
  name: string | null;
  booked: number;
  capacity: number;
}

export function memberEventOccupancy(session: MemberEventOccupancySource): MemberEventOccupancy[] {
  const services = session.professional_services ?? [];
  if (services.length === 0) {
    return [{ name: null, booked: Number(session.booked_count) || 0, capacity: Number(session.effective_capacity) || 0 }];
  }
  const named = services.length > 1;
  return services.map((s) => ({
    name: named ? s.name : null,
    booked: Number(s.occupied ?? 0) || 0,
    capacity: Number(s.capacity) || 0,
  }));
}
