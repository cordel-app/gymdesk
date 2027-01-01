/**
 * #4877 — what a Trial Guest booking may say. Pure: the write is `api/trial-guests.ts`.
 *
 * A guest is a person who is not a Member: a `calendar_event_bookings` row with no
 * `member_id` that carries its own name, contact details and remarks. The text is
 * plain text, stored as typed (line breaks kept) and escaped by whoever draws it.
 */
export const GUEST_NAME_MAX = 255;
export const GUEST_PHONE_MAX = 40;
export const GUEST_EMAIL_MAX = 255;
export const GUEST_REMARKS_MAX = 1000;

export interface TrialGuestInput {
  eventId: number;
  /** `null` on an event that offers no Professional Service; the write refuses it on any other. */
  serviceId: number | null;
  name: string;
  phone: string | null;
  email: string | null;
  remarks: string | null;
}

const posInt = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
};

class Invalid extends Error {}

/** A trimmed text, or null when absent or blank. */
function text(body: any, field: string, max: number): string | null {
  const raw = body?.[field];
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new Invalid(`${field} must be a string`);
  const value = raw.replace(/\r\n?/g, '\n').trim();
  // Counted as MySQL counts a VARCHAR: characters, not UTF-16 units.
  if ([...value].length > max) throw new Invalid(`${field} must be at most ${max} characters`);
  return value || null;
}

/** Validates the `POST /bookings/trial-guests` body; anything malformed is a 400. */
export function parseTrialGuest(body: any): { ok: true; value: TrialGuestInput } | { ok: false; error: string } {
  try {
    const eventId = posInt(body?.class_session_id);
    if (eventId === null) throw new Invalid('class_session_id must be a positive integer');
    const rawService = body?.professional_service_id;
    const serviceId = rawService == null ? null : posInt(rawService);
    if (rawService != null && serviceId === null) throw new Invalid('professional_service_id must be a positive integer');
    const name = text(body, 'guest_name', GUEST_NAME_MAX);
    if (!name) throw new Invalid('guest_name is required');
    const phone = text(body, 'guest_phone', GUEST_PHONE_MAX);
    const email = text(body, 'guest_email', GUEST_EMAIL_MAX);
    if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) throw new Invalid('guest_email must be an email address');
    return { ok: true, value: { eventId, serviceId, name, phone, email, remarks: text(body, 'guest_remarks', GUEST_REMARKS_MAX) } };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, error: err.message };
    throw err;
  }
}
