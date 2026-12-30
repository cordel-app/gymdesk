// Where a **Member**'s profile image lives, what counts as a valid one, and
// which objects a gym may delete (#1374, reshaped by #1449: a WebP master and a
// WebP thumbnail, both made by the server from one uploaded original).
//
// Everything here is pure: the object key, the folder markers, the upload rules
// and the ownership test. The router owns the bytes, the row and the
// authorization — this file owns *where an image goes*, *what is accepted* and
// *what may be removed*, so all three are decided in one place and can be
// unit-tested without a database or a bucket. Same split as
// `nutritionGoalImages.ts` (#1035), `baseNutritionImages.ts` (#715) and
// `exerciseImages.ts` (#719).
//
// One root only: a Member belongs to one gym, so unlike a Personal Goal there is
// no platform-owned row and no `cordel/members/` — a gym operation can only ever
// reach `<gym prefix>/members/`, which the ownership predicate enforces.

import { randomBytes, randomUUID } from 'node:crypto';
import { MEMBERS_FOLDER, storageKeyFromObjectUrl } from '../infra/storage';
import { positiveInteger } from './internalRunRateLimit';

/**
 * `members` — re-exported from `infra/storage.ts` rather than spelled again,
 * because the same string is one of the gym's first-level folder markers: a
 * second literal would be a second spelling waiting to diverge in case, and in
 * R2 a case difference is a different key (#829's rule).
 */
export { MEMBERS_FOLDER };

/**
 * The random part of a **Staff** photo's address (#4782): 128 bits, new for every upload
 * and shared by the master and its thumbnail. A Member's photo uses {@link newMemberPhotoUuid}.
 */
export function newPhotoToken(): string {
  return randomBytes(16).toString('hex');
}

/** Whether `key`'s file name is already `<id>-<random token>[-thumbnail].<ext>`, a Staff photo's (#4782). */
export function isRandomPhotoKey(key: string): boolean {
  return /\/\d+-[0-9a-f]{32}(-thumbnail)?\.[a-z0-9]+$/.test(key);
}

/** What a Member photo's key is built from. */
export interface MemberPhotoSubject {
  id: number | string;
  first_name: string | null;
  last_name: string | null;
}

/** The random part of a Member photo's address: new for every upload, shared by the pair. */
export function newMemberPhotoUuid(): string {
  return randomUUID();
}

/**
 * At most two letters of one part of a name, `Oscar` → `Os`, and never all of it: a part of
 * two letters gives one and a part of one gives none. Accents are dropped (`Álvaro` → `Al`)
 * and so is anything that is not A-Z, so a name in another alphabet gives nothing.
 */
function abbreviate(part: string | null): string {
  const letters = (part ?? '').normalize('NFD').replace(/[^A-Za-z]/g, '');
  const kept = letters.slice(0, Math.min(2, Math.max(0, letters.length - 1)));
  return kept.charAt(0).toUpperCase() + kept.slice(1).toLowerCase();
}

/** `Oscar`, `Segarra` → `OsSe`; empty when neither part gives a letter. */
export function memberPhotoInitials(member: Pick<MemberPhotoSubject, 'first_name' | 'last_name'>): string {
  return abbreviate(member.first_name) + abbreviate(member.last_name);
}

const memberPhotoStem = (folderPrefix: string, member: MemberPhotoSubject): string =>
  [`${folderPrefix}/${MEMBERS_FOLDER}/${member.id}`, memberPhotoInitials(member)].filter(Boolean).join('-');

/**
 * `<gym prefix>/members/<member_id>-<initials>-<uuid>.webp`, e.g. `18-OsSe-<uuid>.webp` —
 * the key a Member's 1080 × 1080 profile image is stored under (#4782). `uuid` is
 * {@link newMemberPhotoUuid}'s: the address is public and cannot be worked out from the id.
 * The full name and the uploaded file's own name never play a part. Every upload gets a new
 * key, so a replacement deletes the previous objects, and a rename moves nothing: the
 * initials are those of the day the photo was uploaded.
 *
 * The server always encodes WebP; `extension` is only for the script that moves an
 * image stored before #1449 (a `.png`) without re-encoding it.
 */
export function buildMemberImageKey(
  folderPrefix: string,
  member: MemberPhotoSubject,
  uuid: string,
  extension = 'webp',
): string {
  return `${memberPhotoStem(folderPrefix, member)}-${uuid}.${extension}`;
}

/** `<gym prefix>/members/<member_id>-<initials>-thumbnail-<uuid>.webp` — the 256 × 256 sibling. */
export function buildMemberImageThumbnailKey(
  folderPrefix: string,
  member: MemberPhotoSubject,
  uuid: string,
  extension = 'webp',
): string {
  return `${memberPhotoStem(folderPrefix, member)}-thumbnail-${uuid}.${extension}`;
}

/** The UUID in a key of the current Member format, or null for a key of any earlier one. */
export function memberPhotoUuid(key: string): string | null {
  return /\/\d+-(?:[A-Z][A-Za-z]{0,3}-)?(?:thumbnail-)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.[a-z0-9]+$/
    .exec(key)?.[1] ?? null;
}

/**
 * Every folder marker between the bucket root and the gym's `members/`,
 * outermost first. Gym Bucket Initialization writes these (`GYM_FOLDERS`), so
 * this is belt-and-braces for a gym whose tree predates the folder — R2 has no
 * directories, so a marker is a zero-byte `…/` object and rewriting one is a
 * no-op.
 */
export function memberImageFolderKeys(folderPrefix: string): string[] {
  return [`${folderPrefix}/`, `${folderPrefix}/${MEMBERS_FOLDER}/`];
}

// ─── Ownership ────────────────────────────────────────────────────────────────

/**
 * Whether the object behind `url` is one **this gym** owns under `members/`,
 * and may therefore delete when the member's image is replaced, moved or
 * removed.
 *
 * The `isGymOwnedImageUrl()` rule (#719 §19), narrowed to this feature's own
 * branch exactly as `isPlatformOwnedExerciseImageUrl()` is: true only for a URL
 * this deployment built (`storageKeyFromObjectUrl()` — a different endpoint or
 * bucket is already "not ours") whose key sits under `<prefix>/members/`. So
 * another gym's folder is false, `cordel/…` is false, a gym's own `goals/`
 * object is false (another feature's object is not this one's to delete), and a
 * hand-typed external URL is false because there is no object of ours behind it.
 *
 * Anchored with a trailing `/` so `gyms/<id>-Fit` can never match
 * `gyms/<other id>-FitnessPlus`.
 */
export function isGymOwnedMemberImageUrl(
  url: string | null | undefined,
  folderPrefix: string | null | undefined,
): boolean {
  if (!url || !folderPrefix) return false;
  const key = storageKeyFromObjectUrl(url);
  if (!key) return false;
  return key.startsWith(`${folderPrefix}/${MEMBERS_FOLDER}/`);
}

// ─── Upload rules (#1449) ─────────────────────────────────────────────────────

/** The two stored sizes, square — what the server makes, never what a client sends. */
export const MEMBER_IMAGE_SIZE = 1080;
export const MEMBER_IMAGE_THUMBNAIL_SIZE = 256;

/** What the server stores both files as. */
export const MEMBER_IMAGE_STORED_MIME = 'image/webp';

/**
 * What a client may *send*: the formats a phone or a website produces. Judged
 * from the decoded bytes (`memberImageProcessing.ts`), never from the declared
 * `Content-Type` or the file name — the type below is only the request's
 * envelope (`image/*`), and a HEIC is not decoded (iOS hands the web view a JPEG
 * for `accept="image/*"`).
 */
export const MEMBER_IMAGE_INPUT_FORMATS = ['jpeg', 'png', 'webp', 'gif'] as const;

/** Largest picture, in pixels, the server will decode (a 50-megapixel camera). */
export const MEMBER_IMAGE_MAX_PIXELS = 50_000_000;

const DEFAULT_MAX_MB = 10;
const CEILING_MAX_MB = 25;

/**
 * The upload ceiling in bytes: `MEMBER_IMAGE_MAX_MB` (megabytes), default 10,
 * never above 25 — `EXERCISE_VIDEO_MAX_MB`'s shape. The upload is buffered in the
 * API process, so this is what bounds that memory, and the browser checks the
 * same number so an oversized file is refused before it is sent.
 */
export function memberImageMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.MEMBER_IMAGE_MAX_MB);
  const mb = Number.isFinite(raw) && raw > 0 ? Math.min(raw, CEILING_MAX_MB) : DEFAULT_MAX_MB;
  return Math.floor(mb * 1024 * 1024);
}

/** What `MEMBER_IMAGE_UPLOAD_RATE_LIMIT_MAX` defaults to when nothing valid is set. */
export const MEMBER_IMAGE_UPLOAD_RATE_LIMIT_DEFAULT_MAX = 30;

/** The window the upload limit is counted over, in milliseconds. */
export const MEMBER_IMAGE_UPLOAD_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

/**
 * Photo uploads one signed-in person may make per window, on top of the global
 * budget (`API_RATE_LIMIT_MAX`, #1395). A photo upload is the one cheap-looking
 * request that is not cheap: the server decodes up to `MEMBER_IMAGE_MAX_MB` of
 * picture and encodes two WebP files, so a loop of uploads costs far more CPU
 * than the same number of reads. Thirty is generous for a person replacing their
 * photo and for a front desk adding members with pictures, and refuses a script.
 */
export function memberImageUploadRateLimitMax(env: NodeJS.ProcessEnv = process.env): number {
  return positiveInteger(env.MEMBER_IMAGE_UPLOAD_RATE_LIMIT_MAX, MEMBER_IMAGE_UPLOAD_RATE_LIMIT_DEFAULT_MAX);
}

/** Why an upload was refused — the router maps each to a status and a message. */
export type MemberImageRejection = 'unreadable' | 'unsupported_format' | 'too_many_pixels';

/** Human-readable reason for each rejection, as the API returns it. */
export const MEMBER_IMAGE_REJECTION_MESSAGES: Record<MemberImageRejection, string> = {
  unreadable: 'The file could not be read as an image',
  unsupported_format: 'Image must be a JPEG, PNG, WebP or GIF file',
  too_many_pixels: `Image is too large: at most ${MEMBER_IMAGE_MAX_PIXELS / 1_000_000} megapixels`,
};
