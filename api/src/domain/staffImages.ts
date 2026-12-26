// Where a **Staff**'s image lives and which objects may be deleted (#2262).
// The pipeline is the Professional Service's (#2010), the Product's (#1715) and
// the Member photo's (#1449): a WebP master and a WebP thumbnail the server makes
// from one uploaded original, so request judgement, processing and upload limits
// are `memberImages.ts`' and `memberImageProcessing.ts`'. This file owns only
// *where a Staff's image goes* and *what may be removed*. Pure.
//
// `<gym storage_folder_prefix>/staff/<id>-<token>.webp` and `…-thumbnail.webp`, the
// token being `newPhotoToken()`'s (#4782): the address never carries the name.

import { STAFF_FOLDER, storageKeyFromObjectUrl } from '../infra/storage';

export { STAFF_FOLDER };

/** `<prefix>/staff/<id>-<token>.webp` — the 1080 × 1080 master. */
export function buildStaffImageKey(
  prefix: string, staffId: number | string, token: string, extension = 'webp',
): string {
  return `${prefix}/${STAFF_FOLDER}/${staffId}-${token}.${extension}`;
}

/** The 256 × 256 sibling: the master's key with `-thumbnail` before the extension. */
export function buildStaffImageThumbnailKey(
  prefix: string, staffId: number | string, token: string, extension = 'webp',
): string {
  return `${prefix}/${STAFF_FOLDER}/${staffId}-${token}-thumbnail.${extension}`;
}

/** Folder markers between the bucket root and `staff/`, outermost first. */
export function staffImageFolderKeys(prefix: string): string[] {
  return [`${prefix}/`, `${prefix}/${STAFF_FOLDER}/`];
}

/**
 * Whether the object behind `url` is one **under `prefix`'s `staff/`** and so
 * may be deleted when a Staff's image is replaced, moved or removed (#719 §19
 * narrowed to this feature): another gym's folder, another feature's object and
 * an external URL are all false.
 */
export function isOwnedStaffImageUrl(url: string | null | undefined, prefix: string | null | undefined): boolean {
  if (!url || !prefix) return false;
  const key = storageKeyFromObjectUrl(url);
  if (!key) return false;
  return key.startsWith(`${prefix}/${STAFF_FOLDER}/`);
}
