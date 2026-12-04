// The Members App background images a Custom Theme can carry (#725, #1038).
//
// Everything here is pure: the slot list, the deterministic object keys and the
// shape the API returns. The router owns the uploads, the rows and the tenant
// checks — this file owns *where an image goes* and *what a client is told*, so
// both are decided in one place and can be unit-tested without a database.

import { buildStorageObjectUrl } from '../infra/storage';
import {
  buildThemeFolderPrefix,
  THEME_MEMBERS_FOLDER,
  THEME_STORAGE_FOLDER,
  themeRootFolderKeys,
} from './themeFolders';

/**
 * The fixed Members App image slots, each mapped to one Members section.
 *
 * #725 defined six and put "additional Members image types" out of scope;
 * #1038 adds the seventh, `personal_goals`, for the My Goals section, and the
 * rule that governed the six governs it: this list is **one** of the two places
 * a slot is written down, the other being the `chk_theme_member_images_slot`
 * CHECK (migration 181, then 219, current definition migration 235). Adding a slot here
 * alone uploads the object to R2 and *then* fails the insert, leaving an orphan
 * and a 500 (CLAUDE.md), so a new slot goes in both — and the key it is stored
 * under is the slot's own name (`personal_goals.png`), which is why the name is
 * the stored value and not a label.
 *
 * #1158 adds the eighth, `next_bookings`, for the dashboard's My Next Bookings
 * card (current CHECK definition: migration 235). The ticket asked for
 * `bookings.png`, and that key is already the My Bookings tile's — `bookings`
 * has been a slot since #725 — so a card stored under it would share that
 * tile's artwork, which is what the ticket's own §6 forbids; the slot is named
 * for the card it paints, and never for the tile beside it.
 */
export const MEMBER_IMAGE_SLOTS = ['training', 'nutrition', 'calendar', 'bookings', 'background', 'membership', 'personal_goals', 'next_bookings'] as const;

export type MemberImageSlot = (typeof MEMBER_IMAGE_SLOTS)[number];

export function isMemberImageSlot(value: unknown): value is MemberImageSlot {
  return typeof value === 'string' && (MEMBER_IMAGE_SLOTS as readonly string[]).includes(value);
}

// #824: a theme's own folder is `themeFolders.ts`' now that both the Members
// backgrounds and the logo hang off it. Re-exported so every existing importer
// of this module keeps working and the tree still has one definition.
// `members_app` — the leaf of a theme's own folder that holds them — moved
// there too with #827, which creates it when the Theme is created.
export { buildThemeFolderPrefix, THEME_MEMBERS_FOLDER, THEME_STORAGE_FOLDER };

/**
 * The one key a slot's image is stored under:
 * `<folderPrefix>/themes/<theme_id>-<theme_slug>/members_app/<slot>.png`.
 *
 * The extension is part of the slot's *fixed name*, not a claim about the
 * bytes: #725 is explicit that `my-training.jpg`, `training-final.png` and
 * `awesome-training-image.webp` must all land on `members_app/training.png`. The
 * uploaded file name never reaches the key, and the object's `Content-Type` is
 * the MIME the server validated — which is what a browser reads. Keeping one
 * key per slot regardless of type is also what makes a replacement incapable of
 * orphaning anything: there is no `training.jpg` for a `training.png` to leave
 * behind.
 */
export function buildThemeMemberImageKey(
  folderPrefix: string,
  themeId: string,
  identifier: string,
  slot: MemberImageSlot,
): string {
  return `${buildThemeFolderPrefix(folderPrefix, themeId, identifier)}/${THEME_MEMBERS_FOLDER}/${slot}.png`;
}

/**
 * Every folder marker between the gym root and a theme's `members_app/`, outermost
 * first — what #725 means by *"automatically create the complete missing folder
 * structure"*. R2 has no directories, so these are the zero-byte `…/` objects
 * `initializeGymBucket()` writes; re-writing one is idempotent and cannot
 * destroy a real object, because a key ending in `/` is never one.
 */
export function themeMemberFolderKeys(folderPrefix: string, themeId: string, identifier: string): string[] {
  const themeFolder = buildThemeFolderPrefix(folderPrefix, themeId, identifier);
  return [
    ...themeRootFolderKeys(folderPrefix),
    `${themeFolder}/`,
    `${themeFolder}/${THEME_MEMBERS_FOLDER}/`,
  ];
}

export interface MemberImageRow {
  slot: string;
  object_key: string;
  modified_at?: Date | string | null;
}

/** `{ training_url, nutrition_url, … }` — one field per slot, always all of them. */
export type MemberImageUrls = Record<`${MemberImageSlot}_url`, string | null>;

/**
 * The Members image configuration of one theme, as every theme-shaped response
 * returns it.
 *
 * Every field is always present: a slot with no row reads `null`, which
 * #725 defines as *"not currently configured"* — the Members App then uses the
 * theme background colour, and resolves nothing else. The row, not the object,
 * is what makes a slot configured, so a removed slot reads `null` even though
 * its object is still in the bucket.
 *
 * The key is deterministic, so replacing an image reuses its URL — hence the
 * `?v=` stamp from the row's `modified_at`, the same cache-buster
 * `themeLogoUrl()` carries.
 */
export function memberImageUrls(rows: MemberImageRow[]): MemberImageUrls {
  const urls = Object.fromEntries(
    MEMBER_IMAGE_SLOTS.map((slot) => [`${slot}_url`, null]),
  ) as MemberImageUrls;
  for (const row of rows) {
    if (!isMemberImageSlot(row.slot)) continue;
    const url = buildStorageObjectUrl(row.object_key);
    if (!url) continue;
    const updatedAt = row.modified_at ? new Date(row.modified_at).getTime() : NaN;
    urls[`${row.slot}_url`] = Number.isNaN(updatedAt) ? url : `${url}?v=${updatedAt}`;
  }
  return urls;
}

/** The empty configuration — one null per slot. Used for a theme with no rows. */
export function emptyMemberImageUrls(): MemberImageUrls {
  return memberImageUrls([]);
}

// ─── Server-side validation (#725: "Images are validated server-side") ───────

/**
 * What a Members background may be. PNG is the format the slot's key is named
 * for; JPEG and WebP are accepted because #725's own example uploads them, and
 * a photographic background is what these slots are for.
 */
export const MEMBER_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

/**
 * 4 MB. A Members background is a full-bleed photograph rather than a logo, so
 * the 512 KB the logo route enforces is too tight — but the bytes are still
 * buffered in the API process (`express.raw`), which is what keeps this bounded
 * rather than open-ended.
 */
export const MEMBER_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Whether the bytes really are the type the request claims. The `Content-Type`
 * header is the client's word, and #725 requires the server to validate
 * independently, so the signature decides:
 *
 *  - PNG  — the 8-byte signature.
 *  - JPEG — `FF D8 FF`.
 *  - WebP — `RIFF....WEBP`.
 *
 * A renamed `.mp4`, a truncated upload and a file whose extension was changed
 * to dodge the picker all fail here, before anything reaches the bucket.
 *
 * The guard on the first line is the same one the route applies to `req.body`,
 * repeated because this function is exported and its argument comes from a
 * request: a string and an array both carry a `length` and numeric indices, so
 * either would read as a half-valid signature here instead of being refused
 * (CodeQL `js/type-confusion-through-parameter-tampering`). Only real bytes can
 * match a signature, so anything else is simply `false`.
 */
export function bytesMatchImageMime(mime: string, body: Buffer): boolean {
  if (typeof body === 'string' || Array.isArray(body) || !Buffer.isBuffer(body)) return false;
  if (mime === 'image/png') {
    return body.length >= 8 && body.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  }
  if (mime === 'image/jpeg') {
    return body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
  }
  if (mime === 'image/webp') {
    return body.length >= 12
      && body.subarray(0, 4).toString('latin1') === 'RIFF'
      && body.subarray(8, 12).toString('latin1') === 'WEBP';
  }
  return false;
}
