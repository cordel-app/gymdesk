/**
 * #1391: what a staff communication is — a title and a message, both trimmed,
 * non-empty and capped. The one place a request body is judged; routes call it
 * and never restate the limits.
 */
export const COMMUNICATION_TITLE_MAX = 120;
export const COMMUNICATION_MESSAGE_MAX = 2000;

export const STAFF_COMMUNICATIONS_FEATURE = 'calendar.staff_communications';

/** #1390: the same alert sent to one Member from the Members page. */
export const MEMBER_COMMUNICATIONS_FEATURE = 'membership.staff_communications';

/**
 * #3563: the optional icon a communication carries, by stable semantic id. The
 * drawings are the apps' (`components/communicationIcons.tsx`, one identical copy
 * per app); this list is the accepted set and the order of the picker's grid, after
 * its first "no icon" cell. No icon is `null` (absent from the payload), never an id.
 */
export const COMMUNICATION_ICONS = [
  'info', 'warning', 'flexed_biceps', 'dumbbell', 'hourglass', 'trumpet',
  'trophy', 'target', 'water_bottle', 'heart_rate', 'calendar', 'bell',
  'medal', 'stopwatch', 'stretching', 'running_shoe', 'checklist', 'star',
  'moon', 'apple', 'kettlebell', 'boxing_glove', 'bicycle', 'yoga',
  'megaphone', 'fire', 'lightning', 'gift', 'party_popper', 'thumbs_up',
  'swimming', 'weight_scale', 'sun', 'location_pin',
] as const;

export type CommunicationIcon = (typeof COMMUNICATION_ICONS)[number];

/**
 * #3563 follow-up: the emoji a communication's icon stands for in a **push**.
 * FCM has no per-message small icon (Android's is a drawable bundled in the app,
 * iOS has none) and a hosted `image` would need a Notification Service Extension
 * on iOS, so the one thing that reaches every handset is a character in the
 * title. `Record<CommunicationIcon, string>` makes the compiler refuse an icon
 * added to the list above without its emoji. Plain, widely supported emoji only
 * (there is no dumbbell, kettlebell or bottle emoji, hence the nearest ones).
 */
export const COMMUNICATION_ICON_EMOJI: Record<CommunicationIcon, string> = {
  info: 'ℹ️', warning: '⚠️', flexed_biceps: '💪', dumbbell: '🏋️', hourglass: '⏳', trumpet: '🎺',
  trophy: '🏆', target: '🎯', water_bottle: '💧', heart_rate: '❤️', calendar: '📅', bell: '🔔',
  medal: '🏅', stopwatch: '⏱️', stretching: '🤸', running_shoe: '👟', checklist: '✅', star: '⭐',
  moon: '🌙', apple: '🍎', kettlebell: '🏋️‍♀️', boxing_glove: '🥊', bicycle: '🚴', yoga: '🧘',
  megaphone: '📣', fire: '🔥', lightning: '⚡', gift: '🎁', party_popper: '🎉', thumbs_up: '👍',
  swimming: '🏊', weight_scale: '⚖️', sun: '☀️', location_pin: '📍',
};

export function isCommunicationIcon(value: unknown): value is CommunicationIcon {
  return typeof value === 'string' && (COMMUNICATION_ICONS as readonly string[]).includes(value);
}

export type CommunicationParse =
  | { ok: true; title: string; message: string; icon: CommunicationIcon | null }
  | { ok: false; error: string };

export function parseCommunicationInput(body: unknown): CommunicationParse {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.title !== 'string' || typeof b.message !== 'string') {
    return { ok: false, error: 'title and message are required' };
  }
  const title = b.title.trim();
  const message = b.message.trim();
  if (!title) return { ok: false, error: 'title is required' };
  if (!message) return { ok: false, error: 'message is required' };
  if (title.length > COMMUNICATION_TITLE_MAX) {
    return { ok: false, error: `title must be at most ${COMMUNICATION_TITLE_MAX} characters` };
  }
  if (message.length > COMMUNICATION_MESSAGE_MAX) {
    return { ok: false, error: `message must be at most ${COMMUNICATION_MESSAGE_MAX} characters` };
  }
  // #3563: absent, null or '' is "no icon"; anything else must be a known id.
  let icon: CommunicationIcon | null = null;
  if (b.icon !== undefined && b.icon !== null && b.icon !== '') {
    if (!isCommunicationIcon(b.icon)) return { ok: false, error: 'icon is not a supported communication icon' };
    icon = b.icon;
  }
  return { ok: true, title, message, icon };
}

/**
 * #3563: the payload fields a communication writes, shared by every sender so an
 * individual and a group communication carry the same contract. `icon` is written
 * only when one was chosen, so a communication without one is stored exactly as before.
 */
export function communicationPayloadFields(parsed: { title: string; message: string; icon: CommunicationIcon | null }) {
  return {
    title: parsed.title,
    message: parsed.message,
    ...(parsed.icon ? { icon: parsed.icon } : {}),
  };
}

/**
 * #2452: the sender's first name for "MESSAGE FROM <name>" — the first word of
 * the acting staff member's display name, `null` when nobody can be named (the
 * Members App then keeps the generic label).
 */
export function senderFirstName(actorName: string | null | undefined): string | null {
  const first = actorName?.trim().split(/\s+/)[0];
  return first ? first : null;
}

/**
 * #3803: who sent a staff communication, as stored in its payload. The staff
 * member's id lets the Members App draw that person's thumbnail beside the
 * alert; it is `null` for an actor with no Staff record (a superadmin), whose
 * alert then shows the standard avatar fallback. The image itself is read
 * when the alert is listed, never copied into the payload.
 */
export function communicationSenderFields(sender: { firstName: string | null; staffId: number | null }) {
  return {
    ...(sender.firstName ? { sender_first_name: sender.firstName } : {}),
    ...(sender.staffId ? { sender_staff_id: sender.staffId } : {}),
  };
}

/** A payload's `sender_staff_id`, when it is a usable id. */
export function payloadSenderStaffId(payload: unknown): number | null {
  const raw = (payload as { sender_staff_id?: unknown } | null)?.sender_staff_id;
  const id = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
}
