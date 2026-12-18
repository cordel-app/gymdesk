/**
 * #4608 — what the Calendar Day view's circular thumbnail and its details
 * popover show for one event, read from a row of `GET /class-sessions` or
 * `GET /calendar-events` exactly as the API reports it. Pure (no React, no
 * `t()`), and it decides nothing the API has not: the effective image (the
 * event's own over its Activity's, `effective_image_url`), the access mode
 * (`access_mode`) and the effective Eligible Professional Services are the
 * API's, never re-derived here.
 */
export type EventAccessMode = 'public' | 'private' | 'professional_services';

export interface EventDayDetails {
  title: string;
  /** The larger image the popover shows; `null` means no thumbnail is drawn at all. */
  imageUrl: string | null;
  thumbnailUrl: string | null;
  minCapacity: number | null;
  maxCapacity: number | null;
  /** 1–5, or `null` when the event has none (N/A). */
  intensity: number | null;
  center: string | null;
  online: boolean;
  space: string | null;
  trainer: string | null;
  accessMode: EventAccessMode | null;
  /** Listed only when the mode is Requires Professional Services; empty otherwise. */
  eligibleServices: string[];
}

const ACCESS_MODES: EventAccessMode[] = ['public', 'private', 'professional_services'];

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function positiveInt(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function eventDayDetails(e: Record<string, any>, title: string): EventDayDetails {
  const imageUrl = text(e.effective_image_url);
  const accessMode = ACCESS_MODES.includes(e.access_mode) ? (e.access_mode as EventAccessMode) : null;
  const intensity = positiveInt(e.intensity_level);
  const services: any[] = Array.isArray(e.eligible_professional_services) ? e.eligible_professional_services : [];
  return {
    title,
    imageUrl,
    // A master with no stored thumbnail still shows, scaled down.
    thumbnailUrl: imageUrl ? (text(e.effective_image_thumbnail_url) ?? imageUrl) : null,
    minCapacity: positiveInt(e.min_participants),
    // The capacity rule's own figure (#3735); `null` (shown as —) when no limit applies.
    maxCapacity: positiveInt(e.effective_capacity ?? e.capacity),
    intensity: intensity != null && intensity <= 5 ? intensity : null,
    center: text(e.center_name),
    online: e.location_type === 'online',
    trainer: text(e.trainer_name),
    space: text(e.space_name),
    accessMode,
    eligibleServices: accessMode === 'professional_services'
      ? services.map((s) => text(s?.name)).filter((n): n is string => n !== null)
      : [],
  };
}
