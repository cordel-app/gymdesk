// The one place a Staff's image is written to and cleared from Cloudflare R2
// (#2262). Request parsing, WebP processing, the upload limiter and the 409 for
// an uninitialized bucket are the Member photo's (`member-image-storage.ts`) and
// are imported, not copied. Staff duplication copies no image, so an object is never
// shared between rows and no variant keys are needed.

import {
  buildStaffImageKey,
  buildStaffImageThumbnailKey,
  staffImageFolderKeys,
  isOwnedStaffImageUrl,
} from '../domain/staffImages';
import { MEMBER_IMAGE_STORED_MIME, newPhotoToken } from '../domain/memberImages';
import type { ProcessedMemberImage } from '../domain/memberImageProcessing';
import { discardUploadedPhoto, swapPhotoReferences, type MemberImageRefusal } from './member-image-storage';
import {
  buildStorageObjectUrl,
  deleteStorageObject,
  describeStorageError,
  ensureStorageFolders,
  getStorageDiagnostics,
  isStorageConfigured,
  StorageOperationError,
  storageKeyFromObjectUrl,
  uploadStorageObject,
} from '../infra/storage';
import { logger } from '../lib/logger';

export interface StaffImageRow {
  id: number;
  image_url: string | null;
  image_thumbnail_url: string | null;
}

export const STAFF_IMAGE_COLUMNS = 'id, image_url, image_thumbnail_url';

/** Best-effort removal of an object the Staff stopped pointing at, after the row moved. */
async function sweepReplacedImage(
  prefix: string | null, staffId: number | string, staleUrl: string | null, keepUrl: string | null,
): Promise<void> {
  if (!staleUrl || staleUrl === keepUrl) return;
  if (!isOwnedStaffImageUrl(staleUrl, prefix)) return;
  const staleKey = storageKeyFromObjectUrl(staleUrl);
  if (!staleKey) return;
  const keepKey = keepUrl ? storageKeyFromObjectUrl(keepUrl) : null;
  if (keepKey && staleKey === keepKey) return;
  try {
    await deleteStorageObject(staleKey);
  } catch (err: any) {
    const details = err instanceof StorageOperationError
      ? err.details
      : describeStorageError(err, { operation: 'deleteStorageObject', key: staleKey });
    logger.warn({ err, details, staffId }, 'Replaced staff image left an orphaned object in Cloudflare R2');
  }
}

const swapStaffImage = (args: Omit<Parameters<typeof swapPhotoReferences>[0], 'selectForUpdate' | 'update'>) =>
  swapPhotoReferences({
    ...args,
    selectForUpdate: 'SELECT image_url, image_thumbnail_url FROM staff WHERE id = ? AND gym_id = ? FOR UPDATE',
    update: `UPDATE staff SET image_url = ?, image_thumbnail_url = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
             WHERE id = ? AND gym_id = ?`,
  });

/**
 * Uploads master and thumbnail under new keys (#4782: a random part per upload, never
 * the name), points the row at both in one `UPDATE`, then deletes the previous objects.
 */
export async function storeStaffImage(args: {
  gymId: string;
  prefix: string;
  staff: StaffImageRow;
  images: ProcessedMemberImage;
  modifiedBy: string | null;
}): Promise<{ image_url: string; image_thumbnail_url: string } | MemberImageRefusal> {
  const { gymId, prefix, staff, images, modifiedBy } = args;
  const token = newPhotoToken();
  const key = buildStaffImageKey(prefix, staff.id, token);
  const thumbnailKey = buildStaffImageThumbnailKey(prefix, staff.id, token);
  const url = buildStorageObjectUrl(key) as string;
  const thumbnailUrl = buildStorageObjectUrl(thumbnailKey) as string;

  const uploaded: string[] = [];
  let failingKey = key;
  try {
    await ensureStorageFolders(staffImageFolderKeys(prefix));
    await uploadStorageObject(key, MEMBER_IMAGE_STORED_MIME, images.image);
    uploaded.push(key);
    failingKey = thumbnailKey;
    await uploadStorageObject(thumbnailKey, MEMBER_IMAGE_STORED_MIME, images.thumbnail);
    uploaded.push(thumbnailKey);
  } catch (err: any) {
    const details = err instanceof StorageOperationError
      ? err.details
      : describeStorageError(err, { operation: 'uploadStorageObject', key: failingKey });
    logger.error(
      { err, details, diagnostics: getStorageDiagnostics(), gymId, staffId: staff.id },
      'Cloudflare R2 staff image upload failed',
    );
    await discardUploadedPhoto(uploaded);
    return { status: 502, body: { error: `Failed to upload image: ${details.message}`, details } };
  }

  let previous;
  try {
    previous = await swapStaffImage({ gymId, id: staff.id, imageUrl: url, thumbnailUrl, modifiedBy });
  } catch (err) {
    await discardUploadedPhoto(uploaded);
    throw err;
  }
  if (!previous) {
    await discardUploadedPhoto(uploaded);
    return { status: 404, body: { error: 'Staff member not found' } };
  }
  await sweepReplacedImage(prefix, staff.id, previous.image_url, url);
  await sweepReplacedImage(prefix, staff.id, previous.image_thumbnail_url, thumbnailUrl);
  return { image_url: url, image_thumbnail_url: thumbnailUrl };
}

/** Clears both references and deletes the gym's own objects; others are left alone. */
export async function clearStaffImage(args: {
  gymId: string;
  prefix: string | null;
  staff: StaffImageRow;
  modifiedBy: string | null;
}): Promise<void> {
  const { gymId, prefix, staff, modifiedBy } = args;
  const previous = await swapStaffImage({ gymId, id: staff.id, imageUrl: null, thumbnailUrl: null, modifiedBy });
  if (previous && isStorageConfigured()) {
    await sweepReplacedImage(prefix, staff.id, previous.image_url, null);
    await sweepReplacedImage(prefix, staff.id, previous.image_thumbnail_url, null);
  }
}
