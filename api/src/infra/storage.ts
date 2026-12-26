import { randomUUID } from 'node:crypto';
import {
  CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';

/**
 * #417 stage 1: platform-wide Cloudflare R2 integration (S3-compatible).
 * Credentials are deploy-time env vars, not per-gym DB-stored secrets —
 * mirrors the MONEI/Clerk pattern (see payments/index.ts's getPaymentProvider).
 * Every gym gets its own folder prefix inside the single shared bucket.
 */

/**
 * #668: every gym root lives under a single `gyms/` prefix inside the shared
 * bucket, so the bucket root stays free for other platform-level trees. It is
 * part of the object key, not a bucket/endpoint setting — see
 * `buildGymFolderPrefix()`. Gyms initialized before #668 keep the prefix
 * captured in `gyms.storage_folder_prefix` (no migration of existing objects).
 */
const GYM_STORAGE_ROOT = 'gyms';

/**
 * #732: `cordel` — the platform's own root inside the same shared bucket, the
 * sibling of `gyms/` (#668). Platform-level assets belong to no gym, so they
 * cannot hang off `gyms.storage_folder_prefix`; this constant is the whole of
 * their prefix, which is why a Base Theme's folder is
 * `cordel/themes/<theme_id>-<name>/` — `buildThemeMemberImageKey()` takes the
 * prefix as its first argument and neither knows nor cares which root it came
 * from. Exported so there is one spelling of the platform root in the codebase:
 * a second literal `'cordel'` anywhere is a bug waiting to diverge from this.
 */
export const PLATFORM_STORAGE_ROOT = 'cordel';

/**
 * `themes` — the branch every theme's own folder hangs off, under the gym root
 * for a Custom Theme and under {@link PLATFORM_STORAGE_ROOT} for a Base Theme
 * (#725, #732). Declared here because it is also one of the gym's top-level
 * folders (#735) and `domain/themeMemberImages.ts` re-exports it as
 * `THEME_STORAGE_FOLDER`, so the string has exactly one spelling.
 *
 * Lowercase since #829, which fixed the whole theme tree's spelling
 * (`themes/<theme_id>-<name>/logo/`, `.../members_app/`). R2 has no directories,
 * so the case *is* the folder: the objects an earlier deployment wrote under
 * `Themes/` are still reachable under their stored keys and are swept by hand
 * (see `docs/go-to-production.md`), because nothing in the API may rewrite a key
 * a row still points at.
 */
export const THEMES_FOLDER = 'themes';

/**
 * `nutrition` — the gym root's own first-level folder for Nutrition Library food
 * images, and the same leaf name under {@link PLATFORM_STORAGE_ROOT} for a base
 * food's. `domain/baseNutritionImages.ts` re-exports it as `NUTRITION_FOLDER`
 * and builds both keys from it.
 */
export const NUTRITION_STORAGE_FOLDER = 'nutrition';

/**
 * `exercises` and its two leaves — the first-level folder every kind of exercise
 * media hangs off, under the gym root for a Gym Exercise and under
 * {@link PLATFORM_STORAGE_ROOT} for a Base one.
 *
 * Declared here, beside {@link THEMES_FOLDER} and for its reason: `GYM_FOLDERS`
 * below writes these very markers and the key builders in
 * `domain/exerciseImages.ts` / `domain/exerciseVideos.ts` write *into* them, so a
 * name spelled twice could diverge in case alone and add a folder rather than
 * rename one. Those modules re-export these rather than restating them.
 *
 * Lowercase since #1035, which brought the whole bucket onto lowercase folder
 * names. R2 has no directories, so the case *is* the folder: the objects an
 * earlier deployment wrote under `Exercises/` are still reachable under their
 * stored keys and are swept by hand (`docs/go-to-production.md`), exactly as
 * #829's `Themes/` tree is — nothing in the API may rewrite a key a row still
 * points at (#1035 §6).
 */
export const EXERCISE_STORAGE_FOLDER = 'exercises';
export const EXERCISE_IMAGES_STORAGE_FOLDER = `${EXERCISE_STORAGE_FOLDER}/images`;
export const EXERCISE_VIDEOS_STORAGE_FOLDER = `${EXERCISE_STORAGE_FOLDER}/videos`;

/**
 * `goals` — the gym-root (and platform-root) branch that holds a **Personal
 * Goal**'s image (#1035 §4/§5, stage 2). Declared here beside
 * {@link THEMES_FOLDER} for the same reason that one is: it is one of the gym's
 * first-level folders *and* the segment a key builder writes into, so the marker
 * {@link initializeGymBucket} creates and the key an upload lands under can
 * never disagree in case — in R2 a case difference is a different key, so a
 * marker spelled `Goals/` would add a folder beside the one uploads populate
 * rather than rename it. `domain/nutritionGoalImages.ts` re-exports it, and that
 * module is the only place a goal-image key is built.
 *
 * Lowercase, like `themes` (#829) and the tree in `docs/cloudflare_structure.md`:
 * this string is a stored object key's own spelling and is not to be re-cased
 * once a row points at it.
 */
export const GOALS_FOLDER = 'goals';

/**
 * `members` — the gym-root branch that holds a **Member**'s profile image
 * (#1374): `<gym prefix>/members/<member_id>-<random token>.webp`. Declared here
 * for {@link GOALS_FOLDER}'s reason: it is one of the gym's first-level folders
 * *and* the segment the key builder writes into, so the marker
 * {@link initializeGymBucket} creates and the key an upload lands under can never
 * disagree in case. `domain/memberImages.ts` re-exports it and is the only place
 * a member-image key is built. Gym-root only: a Member belongs to one gym, so
 * there is no `cordel/members/`.
 *
 * Not the `Members/` #826 removed: that one held nothing (a theme's Members App
 * slots live under `themes/<theme_id>-<name>/members_app/`, #725) and is gone;
 * this one arrives with its writer, lowercase, like every folder since #1035.
 */
export const MEMBERS_FOLDER = 'members';

/**
 * `activities` — the gym-root branch holding an Activity Type's image (#1373):
 * `<gym prefix>/activities/<activity_id>-<activity_name>.png`. Declared here for
 * {@link GOALS_FOLDER}'s reason: the marker {@link initializeGymBucket} creates
 * and the segment the key builder writes into must never disagree in case.
 * `domain/activityImages.ts` re-exports it and is the only place a key is built.
 */
export const ACTIVITIES_FOLDER = 'activities';

/**
 * `plans` — the gym-root branch holding a Membership Plan's image (#1514):
 * `<gym prefix>/plans/<plan_id>-<plan_name>.webp` plus its `-thumbnail.webp`.
 * Declared here for {@link GOALS_FOLDER}'s reason (marker and key builder must
 * never disagree in case); `domain/planImages.ts` re-exports it.
 */
export const PLANS_FOLDER = 'plans';

/**
 * `promotions` — the gym-root branch holding a Promotion's image (#1711):
 * `<gym prefix>/promotions/<promotion_id>-<promotion_name>.webp` plus its
 * `-thumbnail.webp`. Declared here for {@link GOALS_FOLDER}'s reason;
 * `domain/promotionImages.ts` re-exports it.
 */
export const PROMOTIONS_FOLDER = 'promotions';
/** #1715: a Product's image folder, directly under the gym root. */
export const PRODUCTS_FOLDER = 'products';
/** #1765: the gym-level `calendar_events/` root, holding a Calendar Event's own image. */
export const CALENDAR_EVENTS_FOLDER = 'calendar_events';
/** #2010: a Professional Service's image folder, directly under the gym root (and under `cordel/` for a Base service). */
export const PROFESSIONAL_SERVICES_FOLDER = 'professional_services';
/** #2260: a Space's image folder, directly under the gym root. */
export const SPACES_FOLDER = 'spaces';
/** #2262: a Staff member's image folder, directly under the gym root. */
export const STAFF_FOLDER = 'staff';
/** #2261: a Center's image folder, directly under the gym root. */
export const CENTERS_FOLDER = 'centers';
/** #2009: a Base Product's image folder, under `cordel/` only (a gym's imported Product references it by URL). */
export const BASE_PRODUCTS_FOLDER = 'base_products';

/**
 * `nutrition_goals` — a Nutrition Goal's image (#1623), under the gym's own
 * prefix and under {@link PLATFORM_STORAGE_ROOT} for a System goal. Distinct from
 * `nutrition/` (foods) and `goals/` (Personal Goals). Declared here for
 * {@link GOALS_FOLDER}'s reason; `domain/nutritionGoalImages.ts` re-exports it.
 */
export const NUTRITION_GOALS_FOLDER = 'nutrition_goals';

/**
 * `payment_method` — a Base Payment Method's image (#1702), platform-owned only:
 * `cordel/payment_method/<id>-<name>.webp` plus its `-thumbnail.webp`. It is not
 * a gym-root folder, so it is deliberately absent from `GYM_FOLDERS`.
 * `domain/paymentMethodImages.ts` re-exports it.
 */
export const PAYMENT_METHOD_FOLDER = 'payment_method';

/**
 * `meals` — a Base Meal's image (#3328), platform-owned only:
 * `cordel/meals/<id>-<slug>.webp` plus its `-thumbnail.webp`. Not a gym-root
 * folder, so it is absent from `GYM_FOLDERS`. `domain/baseMeals.ts` re-exports it.
 */
export const MEALS_FOLDER = 'meals';

// Folder-marker keys under `gyms/<gym_id>-<gym_name>/` (#417, #668). Parents are
// written as well as leaves so the R2 browser shows the exact tree from the ticket.
//
// #826: the gym root carries the first-level folders something writes into —
// `nutrition/`, `exercises/` and `themes/`, and since #1035 stage 2 `goals/` (a
// Personal Goal's image). #826's rule is what makes that fourth one legitimate:
// a first-level folder exists because something uploads into it, which is why
// the two it removed had to go. `Branding/` (with its `Logo/` and `Images/` leaves)
// and `Members/` were dropped: nothing has written to either since #824 moved the
// theme logo into the theme's own folder (`themes/<theme_id>-<name>/logo/`) and
// #725 put a theme's Members App slots under `themes/<theme_id>-<name>/members_app/`.
// Initialization is what stops creating them; the markers an earlier run already
// wrote are left alone, since removing objects from a gym's bucket is not this
// ticket's business (see `docs/go-to-production.md`).
//
// #1035 lowercased every name (`themes/` already was, from #829) and dropped
// `Nutrition/Images/`: a food's image is the only thing that folder ever held, so
// it is `nutrition/<food_id>-<name>.<ext>` directly under the root now. The old
// mixed-case markers an earlier initialization wrote are left exactly where they
// are and the objects under them still render from their stored keys — R2 has no
// directories, so re-casing a folder creates a second tree rather than renaming
// the first, and §6 forbids moving an object a row still points at. The sweep is
// a production step (`docs/go-to-production.md`).
//
// Every name here is the key builders' own constant and never a literal: the
// strings come from `domain/exerciseImages.ts`, `domain/exerciseVideos.ts`,
// `domain/baseNutritionImages.ts`, `domain/themeFolders.ts` and
// `domain/nutritionGoalImages.ts`, because a marker that disagreed with a builder
// in case alone would add a folder *beside* the one uploads populate rather than
// rename it.
const GYM_FOLDERS = [
  `${NUTRITION_STORAGE_FOLDER}/`,
  `${EXERCISE_STORAGE_FOLDER}/`,
  `${EXERCISE_IMAGES_STORAGE_FOLDER}/`,
  `${EXERCISE_VIDEOS_STORAGE_FOLDER}/`,
  // #735: the gym-level `themes/` root only. A Custom Theme's own
  // `themes/<theme_id>-<name>/members_app/` branch is deliberately *not* created
  // here — it cannot exist before the theme does, and `ensureStorageFolders()`
  // writes it at upload time (#725). Appended rather than slotted in, so every
  // folder that existed before keeps the position it was written in.
  `${THEMES_FOLDER}/`,
  // #1035 stage 2: the gym-level `goals/` root, holding a Personal Goal's image.
  // Appended for the reason above — a folder inserted in the middle would change
  // the order every existing gym's markers were written in — and it has a writer
  // from the day it appears (`POST /personal-goals/:id/image`), which is what
  // #826 required of a first-level folder when it removed the two that had none.
  // It has no leaf: a goal's image is all this branch holds, so the key is
  // `goals/<goal_id>-<name>.png` directly under it.
  `${GOALS_FOLDER}/`,
  // #1374: the gym-level `members/` root, holding a Member's profile image.
  // Appended last for the reason above, and with its writer from the day it
  // appears (`POST /members/:id/image`) — #826's condition for a first-level
  // folder. No leaf: the key is `members/<member_id>-<token>.webp` directly
  // under it.
  `${MEMBERS_FOLDER}/`,
  // #1373: the gym-level `activities/` root, holding an Activity Type's image.
  // Appended last, with its writer (`POST /activity-types/:id/image`).
  `${ACTIVITIES_FOLDER}/`,
  // #1514: the gym-level `plans/` root, holding a Membership Plan's image.
  // Appended last, with its writer (`POST /membership-plans/:id/image`).
  `${PLANS_FOLDER}/`,
  // #1623: the gym-level `nutrition_goals/` root, holding a Nutrition Goal's
  // image. Appended last, with its writer (`POST /nutrition-goals/:id/image`).
  `${NUTRITION_GOALS_FOLDER}/`,
  // #1711: the gym-level `promotions/` root, holding a Promotion's image.
  // Appended last, with its writer (`POST /promotions/:id/image`).
  `${PROMOTIONS_FOLDER}/`,
  // #1715: the gym-level `products/` root, holding a Product's image.
  // Appended last, with its writer (`POST /products/:id/image`).
  `${PRODUCTS_FOLDER}/`,
  // #1765: the gym-level `calendar_events/` root, holding a Calendar Event's image.
  // Appended last, with its writer (`POST /(class-sessions|calendar-events)/:id/image`).
  `${CALENDAR_EVENTS_FOLDER}/`,
  // #2010: the gym-level `professional_services/` root, holding a Professional
  // Service's image. Appended last, with its writer (`POST /professional-services/:id/image`).
  `${PROFESSIONAL_SERVICES_FOLDER}/`,
  // #2260: the gym-level `spaces/` root, holding a Space's image. Appended last, with its writer.
  `${SPACES_FOLDER}/`,
  // #2262: the gym-level `staff/` root, holding a Staff member's image.
  // Appended last, with its writer (`POST /staff/:id/image`).
  `${STAFF_FOLDER}/`,
  // #2261: the gym-level `centers/` root, holding a Center's image.
  // Appended last, with its writer (`POST /centers/:id/image`).
  `${CENTERS_FOLDER}/`,
];

let cachedClient: S3Client | null = null;

function getConfig() {
  return {
    endpoint: process.env.CLOUDFLARE_R2_ENDPOINT,
    accessKeyId: process.env.CLOUDFLARE_R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY,
    bucket: process.env.CLOUDFLARE_R2_BUCKET,
    publicUrl: process.env.CLOUDFLARE_R2_PUBLIC_URL,
  };
}

/** Whether this deployment has R2 configured at all (platform-wide, not per-gym). */
export function isStorageConfigured(): boolean {
  return getMissingStorageConfigKeys().length === 0;
}

/**
 * Names of the CLOUDFLARE_R2_* env vars that are unset, so 503 responses can
 * tell an admin exactly what's missing instead of a generic "not configured".
 */
export function getMissingStorageConfigKeys(): string[] {
  const { endpoint, accessKeyId, secretAccessKey, bucket } = getConfig();
  const missing: string[] = [];
  if (!endpoint) missing.push('CLOUDFLARE_R2_ENDPOINT');
  if (!accessKeyId) missing.push('CLOUDFLARE_R2_ACCESS_KEY_ID');
  if (!secretAccessKey) missing.push('CLOUDFLARE_R2_SECRET_ACCESS_KEY');
  if (!bucket) missing.push('CLOUDFLARE_R2_BUCKET');
  return missing;
}

function getClient(): S3Client {
  if (cachedClient) return cachedClient;
  const { endpoint, accessKeyId, secretAccessKey } = getConfig();
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error('Cloudflare R2 storage is not configured for this deployment');
  }
  cachedClient = new S3Client({
    region: 'auto',
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
    // #542: aws-sdk-js v3 >= 3.729 defaults both of these to WHEN_SUPPORTED,
    // which makes PutObject send a trailing CRC32 checksum with
    // `content-encoding: aws-chunked`. R2 rejects that combination, so every
    // upload — including the zero-byte folder markers below — fails against a
    // correctly configured bucket. R2 never *requires* a checksum, so pinning
    // both to WHEN_REQUIRED restores the pre-3.729 wire format with no loss.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return cachedClient;
}

// ─── Diagnostics (#542) ───────────────────────────────────────────────────────
//
// R2 failures reach an admin as a one-line toast, which is not enough to tell
// a wrong endpoint from a wrong bucket from a bad key. The two helpers below
// turn a failure into structured, *non-secret* detail that the 502/503 bodies
// can carry into the UI. Neither ever returns the access key or the secret —
// only their lengths, which is enough to spot a truncated or whitespace-padded
// value without disclosing it.

export interface StorageDiagnostics {
  /** Hostname of CLOUDFLARE_R2_ENDPOINT, or null when unset/unparseable. */
  endpointHost: string | null;
  endpointProtocol: string | null;
  /**
   * Path portion of the endpoint. Must be empty — a non-empty value usually
   * means the bucket name was appended to the endpoint by mistake.
   */
  endpointPath: string | null;
  /** True when CLOUDFLARE_R2_ENDPOINT is set but not a parseable URL. */
  endpointMalformed: boolean;
  bucket: string | null;
  accessKeyIdLength: number;
  secretAccessKeyLength: number;
  missingConfig: string[];
}

/** Non-secret snapshot of the R2 configuration, safe to return to a superadmin. */
export function getStorageDiagnostics(): StorageDiagnostics {
  const { endpoint, accessKeyId, secretAccessKey, bucket } = getConfig();
  let endpointHost: string | null = null;
  let endpointProtocol: string | null = null;
  let endpointPath: string | null = null;
  let endpointMalformed = false;
  if (endpoint) {
    try {
      const url = new URL(endpoint);
      endpointHost = url.host;
      endpointProtocol = url.protocol.replace(':', '');
      endpointPath = url.pathname === '/' ? '' : url.pathname;
    } catch {
      endpointMalformed = true;
    }
  }
  return {
    endpointHost,
    endpointProtocol,
    endpointPath,
    endpointMalformed,
    bucket: bucket ?? null,
    accessKeyIdLength: accessKeyId?.length ?? 0,
    secretAccessKeyLength: secretAccessKey?.length ?? 0,
    missingConfig: getMissingStorageConfigKeys(),
  };
}

export interface StorageErrorDetails {
  /** Which storage call failed, e.g. `initializeGymBucket` or `uploadGymImage`. */
  operation: string;
  message: string;
  /** SDK error class, e.g. `NoSuchBucket`, `SignatureDoesNotMatch`. */
  name: string | null;
  /** S3 error code from the response body, when the SDK parsed one. */
  code: string | null;
  httpStatusCode: number | null;
  requestId: string | null;
  /** Retry attempts the SDK made before giving up. */
  attempts: number | null;
  /** The object key the failing request targeted, when known. */
  key: string | null;
  bucket: string | null;
  /** Underlying cause chain (`err.cause`), outermost first. */
  causes: string[];
}

/**
 * Flattens an @aws-sdk/client-s3 rejection into a serializable shape. The SDK
 * hides most of what matters on `$metadata` and on non-enumerable fields, so
 * `JSON.stringify(err)` and `err.message` alone both lose it.
 */
export function describeStorageError(
  err: unknown,
  context: { operation: string; key?: string | null; bucket?: string | null } = { operation: 'unknown' },
): StorageErrorDetails {
  const e = (err ?? {}) as Record<string, any>;
  const metadata = (e.$metadata ?? {}) as Record<string, any>;
  const causes: string[] = [];
  let cause = e.cause;
  // Bounded so a self-referencing cause chain can't spin forever.
  for (let depth = 0; cause && depth < 5; depth += 1) {
    const causeMessage = (cause as any)?.message ?? String(cause);
    if (causeMessage) causes.push(causeMessage);
    cause = (cause as any)?.cause;
  }
  return {
    operation: context.operation,
    message: e.message ?? (typeof err === 'string' ? err : 'unknown error'),
    name: e.name ?? null,
    code: e.Code ?? e.code ?? null,
    httpStatusCode: metadata.httpStatusCode ?? null,
    requestId: metadata.requestId ?? metadata.extendedRequestId ?? null,
    attempts: metadata.attempts ?? null,
    key: context.key ?? e.Key ?? null,
    bucket: context.bucket ?? getConfig().bucket ?? null,
    causes,
  };
}

/** Error thrown by the storage layer, carrying the key/operation that failed. */
export class StorageOperationError extends Error {
  readonly details: StorageErrorDetails;

  constructor(details: StorageErrorDetails, cause: unknown) {
    super(details.message);
    this.name = 'StorageOperationError';
    this.details = details;
    this.cause = cause;
  }
}

/**
 * Strip path separators and anything but alphanumerics/-/_ from a name that is
 * about to become one folder of an object key. The one sanitizer for the whole
 * tree: the gym folder (#417) and a Custom Theme's own folder (#725) are both
 * built with it, so a name can never introduce a `/`, a space or a character
 * that would have to be escaped in a URL.
 */
export function sanitizeStorageFolderName(name: string): string {
  return name
    .trim()
    .replace(/\s+/g, '')
    .replace(/[^A-Za-z0-9_-]/g, '');
}

/** Historical name of {@link sanitizeStorageFolderName}, kept for gym callers. */
export const sanitizeGymFolderName = sanitizeStorageFolderName;

/**
 * A *name* as it appears inside an object key — `Salmon, Atlantic` →
 * `Salmon-Atlantic`, `Barbell Back Squat` → `Barbell-Back-Squat`.
 *
 * Deliberately not {@link sanitizeStorageFolderName}, which deletes whitespace
 * outright (`BarbellBackSquat`): that one labels a *folder*, this one carries a
 * phrase a person typed. The rules, in order:
 *
 *  1. Anything that is not a letter, digit, `_` or `-` becomes a separator —
 *     spaces, commas, `%`, `/`, accents, and anything else that would have to be
 *     escaped in a URL. Combining marks are stripped first, so `Jamón` reads as
 *     `Jamon` rather than `Jam-n`.
 *  2. Runs of separators collapse to a single `-`, and leading/trailing ones go.
 *  3. An empty result (a name of nothing but punctuation) becomes `fallback`, so
 *     a key can never end up as `…/12-.png`.
 *
 * Deterministic and case-preserving: the same name always yields the same key,
 * which is what makes a re-upload overwrite rather than orphan. One rule, two
 * callers — `sanitizeNutritionImageName()` (#715) and
 * `sanitizeExerciseImageName()` (#719) differ only in their fallback word.
 */
export function sanitizeStorageObjectName(name: string, fallback: string): string {
  const sanitized = (name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return sanitized.length > 0 ? sanitized : fallback;
}

/**
 * `gyms/<gym_id>-<sanitized_gym_name>`, guaranteed to contain no spaces.
 * The `gyms/` root (#668) is part of the key prefix that gets captured in
 * `gyms.storage_folder_prefix` at initialize time, so both the folder markers
 * and every later upload land under it without a second concatenation site.
 */
export function buildGymFolderPrefix(gymId: string, gymName: string): string {
  return `${GYM_STORAGE_ROOT}/${gymId}-${sanitizeGymFolderName(gymName)}`;
}

/**
 * Creates the standard folder structure for a gym inside the shared bucket,
 * under the root `folderPrefix` (`gyms/<gym_id>-<gym_name>` since #668).
 * R2/S3 has no real directories — a zero-byte object whose key ends in `/`
 * is the conventional "folder marker" most S3-compatible browsers render.
 */
export async function initializeGymBucket(folderPrefix: string): Promise<void> {
  const { bucket } = getConfig();
  const client = getClient();
  const keys = [`${folderPrefix}/`, ...GYM_FOLDERS.map((folder) => `${folderPrefix}/${folder}`)];
  for (const key of keys) {
    try {
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: '',
      }));
    } catch (err) {
      // #542: name the exact marker key that failed — the folder tree is
      // written one object at a time, so "which key" narrows a partial failure.
      throw new StorageOperationError(
        describeStorageError(err, { operation: 'initializeGymBucket', key, bucket }),
        err,
      );
    }
  }
}

/**
 * Writes zero-byte folder markers, outermost first, for a branch of the tree
 * that `initializeGymBucket()` did not create — a Custom Theme's own folder and
 * its `members_app/` leaf (#725), which cannot exist at gym-initialize time because
 * the theme does not exist yet.
 *
 * Idempotent and non-destructive by construction: every key ends in `/`, so the
 * object it overwrites is always another marker, never a file. Existing markers
 * are simply rewritten with the same empty body, which is what "safely reused"
 * means for a store with no directories.
 */
export async function ensureStorageFolders(keys: string[]): Promise<void> {
  const { bucket } = getConfig();
  const client = getClient();
  for (const key of keys) {
    try {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: '' }));
    } catch (err) {
      throw new StorageOperationError(
        describeStorageError(err, { operation: 'ensureStorageFolders', key, bucket }),
        err,
      );
    }
  }
}

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  // #713: theme logos allow SVG (`themes.ts`/`gym-themes.ts`' ALLOWED_MIME_TYPES).
  // The image-upload routes don't, so adding it here changes nothing for them.
  'image/svg+xml': 'svg',
};

/**
 * Extension for a validated MIME type — the server never takes the extension
 * from the client (#713): the uploaded file's name plays no part in the key.
 * `bin` for an unmapped type, so an unknown MIME can never produce an
 * extensionless key.
 */
export function extensionForMime(mime: string): string {
  return MIME_EXTENSIONS[mime] ?? 'bin';
}

/**
 * The origin a browser reads the bucket from, with no trailing slash.
 *
 * `CLOUDFLARE_R2_ENDPOINT` is the **S3 API** endpoint the client uploads
 * through, and it answers every unauthenticated GET with `400 Authorization`,
 * so a URL built on it renders as a broken image. Reading needs the bucket's
 * public origin instead: its r2.dev Public Development URL or a custom domain
 * connected to it. That is `CLOUDFLARE_R2_PUBLIC_URL`, and it serves the bucket
 * *root*, so the bucket name is not part of the path.
 *
 * Without it the origin falls back to the private composition
 * (`endpoint + bucket`) every URL used before, so a deployment that has not set
 * it behaves exactly as it did. Null when neither can be built.
 */
function publicStorageBase(): string | null {
  const { bucket, endpoint, publicUrl } = getConfig();
  const configured = publicUrl?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  if (!endpoint || !bucket) return null;
  return legacyStorageBase(endpoint, bucket);
}

/**
 * `endpoint + bucket`: the private S3-API composition every stored URL used
 * before `CLOUDFLARE_R2_PUBLIC_URL` existed. Rows written then still hold it,
 * so it stays a URL this deployment built.
 */
function legacyStorageBase(endpoint: string, bucket: string): string {
  // Byte-for-byte the old composition, trailing slash and all: the rows that
  // hold it were written by exactly this concatenation.
  return `${endpoint}/${bucket}`;
}

/**
 * Every base a URL this deployment built can start with: the public origin
 * first, then the legacy private composition when that is a different string.
 */
function storageBases(): string[] {
  const { bucket, endpoint } = getConfig();
  const bases: string[] = [];
  const current = publicStorageBase();
  if (current) bases.push(current);
  if (endpoint && bucket) {
    const legacy = legacyStorageBase(endpoint, bucket);
    if (!bases.includes(legacy)) bases.push(legacy);
  }
  return bases;
}

/**
 * Public URL of a stored object: {@link publicStorageBase} + key. Null for a
 * missing key, and null when the deployment has no R2 configured, so a caller
 * can't hand out a half-built URL.
 */
export function buildStorageObjectUrl(key: string | null | undefined): string | null {
  const base = publicStorageBase();
  if (!key || !base) return null;
  return `${base}/${key}`;
}

/**
 * The inverse of {@link buildStorageObjectUrl}: the object key inside a URL this
 * deployment built, or null for anything else: a URL from a different
 * endpoint/bucket, a hand-written one, or a key-less prefix.
 *
 * "Built by this deployment" covers both forms: the public origin, and the
 * private `endpoint + bucket` composition that rows written before
 * `CLOUDFLARE_R2_PUBLIC_URL` still hold. Both name the same object.
 *
 * Null means "not ours", which is the only safe answer for a caller that is
 * about to *delete* the object it names (#715: cleaning up the object a renamed
 * base food left behind). Never guess a key from a URL this deployment did not
 * produce.
 */
export function storageKeyFromObjectUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  for (const base of storageBases()) {
    const prefix = `${base}/`;
    if (!url.startsWith(prefix)) continue;
    const key = url.slice(prefix.length);
    return key.length > 0 ? key : null;
  }
  return null;
}

/**
 * Every URL form a stored row may hold for `key`: the public URL and the legacy
 * private one. A caller asking "does any row still point at this object?" must
 * match all of them, because rows written before `CLOUDFLARE_R2_PUBLIC_URL`
 * keep the old form until they are rewritten. A string comparison against the
 * new form alone would miss them and delete an object still in use.
 */
export function storageObjectUrlForms(key: string): string[] {
  return storageBases().map((base) => `${base}/${key}`);
}

/**
 * Writes `body` at an exact key and returns its public URL. Used where the key
 * is part of the contract rather than generated — the Custom Theme logo (#713).
 */
export async function uploadStorageObject(key: string, mime: string, body: Buffer): Promise<string> {
  const { bucket } = getConfig();
  const client = getClient();
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: mime,
    }));
  } catch (err) {
    throw new StorageOperationError(
      describeStorageError(err, { operation: 'uploadStorageObject', key, bucket }),
      err,
    );
  }
  return buildStorageObjectUrl(key) as string;
}

/**
 * Reads one object back. #713 uses it to serve an R2-backed theme logo through
 * the public `GET /themes/:id/logo` endpoint: the Payment app loads that URL
 * under `img-src 'self'` (its nginx proxies `/themes/` for exactly that
 * reason), and CSP still matches a redirect's host — so the endpoint returns
 * the bytes rather than pointing the browser at the bucket. Clients that can
 * reach R2 directly use the `logo_url` on the theme-shaped responses instead.
 */
export async function getStorageObject(key: string): Promise<{ body: Buffer; contentType: string | null }> {
  const { bucket } = getConfig();
  const client = getClient();
  try {
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const bytes = await (result.Body as any)?.transformToByteArray();
    if (!bytes) throw new Error('Object has no body');
    return { body: Buffer.from(bytes), contentType: result.ContentType ?? null };
  } catch (err) {
    throw new StorageOperationError(
      describeStorageError(err, { operation: 'getStorageObject', key, bucket }),
      err,
    );
  }
}

/** One object a prefix listing returned. */
export interface StorageObjectSummary {
  key: string;
  size: number;
  lastModified: Date | null;
}

/**
 * Lists the objects under a prefix (#1077, the Mobile builds page).
 *
 * R2 has no directories, so this is a prefix scan: every key that starts with
 * `prefix`, in the order S3 returns them (lexicographic), paged until the listing
 * says it is complete. `maxKeys` bounds the total so a runaway prefix cannot turn a
 * page load into an unbounded scan; the caller says how many it can use.
 */
export async function listStorageObjects(prefix: string, maxKeys = 1000): Promise<StorageObjectSummary[]> {
  const { bucket } = getConfig();
  const client = getClient();
  const out: StorageObjectSummary[] = [];
  let token: string | undefined;
  try {
    do {
      const page = await client.send(new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: token,
        MaxKeys: Math.min(1000, maxKeys - out.length),
      }));
      for (const item of page.Contents ?? []) {
        if (!item.Key) continue;
        out.push({ key: item.Key, size: item.Size ?? 0, lastModified: item.LastModified ?? null });
      }
      token = page.IsTruncated && out.length < maxKeys ? page.NextContinuationToken : undefined;
    } while (token);
  } catch (err) {
    throw new StorageOperationError(
      describeStorageError(err, { operation: 'listStorageObjects', key: prefix, bucket }),
      err,
    );
  }
  return out;
}

/**
 * Copies one object inside the bucket, server-side — nothing is downloaded and
 * re-uploaded, so a theme clone costs no API bandwidth whatever the asset's
 * size (#1041).
 *
 * `CopySource` is `<bucket>/<key>`, and each path segment is encoded
 * separately: the whole string encoded with `encodeURIComponent()` would escape
 * the `/`s that separate the folders and R2 would read the result as one
 * key-shaped name, while leaving it raw would break on any character a key may
 * legitimately carry. The destination `Key` is sent unencoded, as every other
 * command here sends it.
 *
 * The object's metadata — `Content-Type` above all — travels with the copy by
 * default (`MetadataDirective: 'COPY'` is S3's own default), which is what
 * makes a copied background render as the type it was uploaded as rather than
 * as the `.png` its slot's key is named for (#725).
 *
 * A missing source is a failure, not a silent no-op: the caller is copying an
 * object a row points at, so "it is not there" is exactly what it needs to be
 * told.
 */
export async function copyStorageObject(sourceKey: string, destKey: string): Promise<string> {
  const { bucket } = getConfig();
  const client = getClient();
  const copySource = [bucket, ...sourceKey.split('/')].map((part) => encodeURIComponent(part ?? '')).join('/');
  try {
    await client.send(new CopyObjectCommand({ Bucket: bucket, Key: destKey, CopySource: copySource }));
  } catch (err) {
    throw new StorageOperationError(
      describeStorageError(err, { operation: 'copyStorageObject', key: destKey, bucket }),
      err,
    );
  }
  return buildStorageObjectUrl(destKey) as string;
}

/**
 * Removes one object. #713 needs this so replacing a logo with a different file
 * type doesn't leave the previous `logo.<old ext>` behind as an orphan, and so
 * clearing a logo removes the file and not just the row's reference to it.
 */
export async function deleteStorageObject(key: string): Promise<void> {
  const { bucket } = getConfig();
  const client = getClient();
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  } catch (err) {
    throw new StorageOperationError(
      describeStorageError(err, { operation: 'deleteStorageObject', key, bucket }),
      err,
    );
  }
}

/**
 * #417 stage 2: uploads an image into a gym's folder and returns its public
 * URL. Per the issue thread's confirmed resolution, the URL is built from
 * the endpoint + bucket + key rather than requesting a presigned/CDN URL —
 * consistent with how `initializeGymBucket()`'s folder keys are addressed.
 */
export async function uploadGymImage(
  folderPrefix: string,
  folder: string,
  mime: string,
  body: Buffer,
): Promise<string> {
  const key = `${folderPrefix}/${folder}/${randomUUID()}.${extensionForMime(mime)}`;
  try {
    return await uploadStorageObject(key, mime, body);
  } catch (err) {
    // Keep the operation name callers (and #542's diagnostics) have always seen
    // for this route, even though the PutObject now goes through the helper.
    if (err instanceof StorageOperationError) {
      throw new StorageOperationError({ ...err.details, operation: 'uploadGymImage' }, err.cause);
    }
    throw err;
  }
}
