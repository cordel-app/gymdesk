import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

/**
 * #2952 — Cordel → Export / Import, the Admin's pure half: what an archive holds,
 * how it is built and read, and what an operation's summary counts. The page
 * does the requests (one entity at a time, so it can show progress and keep
 * going past a failure); everything it decides is decided here, so it can be
 * asserted without a browser.
 *
 * The archive is a ZIP of:
 *  - `manifest.json` — the format, its version, when and what was exported;
 *  - `<type>/<slug>.json` — one file per entity: its `slug`, its own content
 *    (`data`) and, per image slot, the path of that image inside the archive;
 *  - `images/<type>/<slug>-<slot>.<ext>` — the image files themselves;
 *  - `images/<type>/<slug>-<slot>-thumbnail.<ext>` — the stored thumbnail of a
 *    slot, for a type whose export reports one (#3373). It is the archive's copy
 *    of what the source held; an import never uploads it, because the entity's
 *    own image writer makes the thumbnail again from the master it receives.
 *
 * Which types exist is the API's answer (`GET /platform/transfer/types`); this
 * module only knows their labels.
 */
export const TRANSFER_FORMAT = 'cordel-entity-transfer';
export const TRANSFER_FORMAT_VERSION = 1;
export const MANIFEST_PATH = 'manifest.json';

/** The locale key under the `transfer` namespace each known type is labelled with. */
const TYPE_LABEL_KEYS: Record<string, string> = {
  muscles: 'type_muscles',
  payment_providers: 'type_payment_providers',
  base_payment_methods: 'type_base_payment_methods',
  base_professional_services: 'type_base_professional_services',
  base_personal_goals: 'type_base_personal_goals',
  base_nutrition_goals: 'type_base_nutrition_goals',
  base_nutrition_library: 'type_base_nutrition_library',
  base_exercises: 'type_base_exercises',
  gyms: 'type_gyms',
  base_meals: 'type_base_meals',
  base_themes: 'type_base_themes',
};

/** A type's label key, or null when the type has none (the page then shows the type as is). */
export function transferTypeLabelKey(type: string): string | null {
  return TYPE_LABEL_KEYS[type] ?? null;
}

/** One entity as `GET /platform/transfer/<type>` answers it. */
export interface ExportRecord {
  slug: string;
  data: Record<string, unknown>;
  /** The stored URL of each image slot, or null when the slot is empty. */
  images: Record<string, string | null>;
  /** The stored thumbnail URL of each image slot, for a type that reports them (#3373). */
  thumbnails?: Record<string, string | null>;
}

/** One entity collected for the archive: the record and the bytes of each image it has. */
export interface CollectedEntity {
  type: string;
  record: ExportRecord;
  images: Record<string, { bytes: Uint8Array; extension: string }>;
  thumbnails?: Record<string, { bytes: Uint8Array; extension: string }>;
}

/** One entity read back from an archive, ready to import. */
export interface ArchiveEntity {
  type: string;
  slug: string;
  data: Record<string, unknown>;
  images: Record<string, { bytes: Uint8Array; mime: string }>;
  /** The archived thumbnails, read for completeness and never uploaded. */
  thumbnails: Record<string, { bytes: Uint8Array; mime: string }>;
  /** The slots the archive lists as empty (`null`): removed on import where the type supports it (#3917). */
  removedImages: string[];
}

/**
 * #3917: the types whose import removes an image the archive lists as empty, through
 * `DELETE /platform/transfer/<type>/<slug>/image/<slot>`. Every other type leaves the
 * destination's image alone, as before.
 */
const TYPES_REMOVING_IMAGES: ReadonlySet<string> = new Set(['base_themes']);

/** The image slots an import of `entity` must clear on the destination. */
export function imageSlotsToRemove(entity: Pick<ArchiveEntity, 'type' | 'removedImages'>): string[] {
  return TYPES_REMOVING_IMAGES.has(entity.type) ? entity.removedImages : [];
}

export interface ArchiveProblem {
  path: string;
  message: string;
}

export function entityJsonPath(type: string, slug: string): string {
  return `${type}/${slug}.json`;
}

export function imageArchivePath(type: string, slug: string, slot: string, extension: string): string {
  return `images/${type}/${slug}-${slot}.${extension}`;
}

export function thumbnailArchivePath(type: string, slug: string, slot: string, extension: string): string {
  return `images/${type}/${slug}-${slot}-thumbnail.${extension}`;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  // A Base Theme logo may be an SVG (#3860): the logo's writer accepts one.
  svg: 'image/svg+xml',
};

/** The image extension a stored URL names, `webp` when it names none the API accepts. */
export function imageExtensionFromUrl(url: string): string {
  const path = url.split('?')[0].split('#')[0];
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return ext in MIME_BY_EXTENSION ? ext : 'webp';
}

export function mimeForImagePath(path: string): string | null {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? null;
}

/** The image slots of a record that hold an image, in the record's order. */
export function imageSlotsToCollect(record: ExportRecord): { slot: string; url: string }[] {
  return Object.entries(record.images ?? {})
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')
    .map(([slot, url]) => ({ slot, url }));
}

/** The thumbnail slots of a record that hold one, in the record's order. */
export function thumbnailSlotsToCollect(record: ExportRecord): { slot: string; url: string }[] {
  return Object.entries(record.thumbnails ?? {})
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')
    .map(([slot, url]) => ({ slot, url }));
}

/** `cordel-export-2026-11-17T10-30-00Z.zip` — sortable and safe on every file system. */
export function archiveFileName(now: Date): string {
  return `cordel-export-${now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-')}.zip`;
}

/** Builds the ZIP from the entities collected. */
export function buildArchive(types: string[], entities: CollectedEntity[], now: Date): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const counts: Record<string, number> = {};
  for (const type of types) counts[type] = 0;
  for (const entity of entities) {
    const { type, record } = entity;
    const imagePaths: Record<string, string | null> = {};
    for (const slot of Object.keys(record.images ?? {})) {
      const image = entity.images[slot];
      if (!image) { imagePaths[slot] = null; continue; }
      const path = imageArchivePath(type, record.slug, slot, image.extension);
      files[path] = image.bytes;
      imagePaths[slot] = path;
    }
    let thumbnailPaths: Record<string, string | null> | undefined;
    if (record.thumbnails) {
      thumbnailPaths = {};
      for (const slot of Object.keys(record.thumbnails)) {
        const thumb = entity.thumbnails?.[slot];
        if (!thumb) { thumbnailPaths[slot] = null; continue; }
        const path = thumbnailArchivePath(type, record.slug, slot, thumb.extension);
        files[path] = thumb.bytes;
        thumbnailPaths[slot] = path;
      }
    }
    files[entityJsonPath(type, record.slug)] = strToU8(JSON.stringify({
      format: TRANSFER_FORMAT,
      version: TRANSFER_FORMAT_VERSION,
      type,
      slug: record.slug,
      data: record.data,
      images: imagePaths,
      ...(thumbnailPaths ? { thumbnails: thumbnailPaths } : {}),
    }, null, 2));
    counts[type] = (counts[type] ?? 0) + 1;
  }
  files[MANIFEST_PATH] = strToU8(JSON.stringify({
    format: TRANSFER_FORMAT,
    version: TRANSFER_FORMAT_VERSION,
    exported_at: now.toISOString(),
    types,
    counts,
  }, null, 2));
  return zipSync(files, { level: 6 });
}

/**
 * Reads an archive back. Only the entity files of `types` are returned; a file
 * that cannot be read, or that names an image the archive does not hold, is a
 * problem naming its path, and the rest of the archive is still read.
 */
export function readArchive(
  zip: Uint8Array,
  types: string[],
): { entities: ArchiveEntity[]; problems: ArchiveProblem[] } {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip);
  } catch {
    return { entities: [], problems: [{ path: '', message: 'not_a_zip' }] };
  }
  const entities: ArchiveEntity[] = [];
  const problems: ArchiveProblem[] = [];
  const wanted = new Set(types);
  for (const path of Object.keys(files).sort()) {
    const match = /^([a-z_]+)\/([^/]+)\.json$/.exec(path);
    if (!match || !wanted.has(match[1])) continue;
    let doc: any;
    try {
      doc = JSON.parse(strFromU8(files[path]));
    } catch {
      problems.push({ path, message: 'invalid_json' });
      continue;
    }
    if (!doc || doc.format !== TRANSFER_FORMAT || doc.type !== match[1] || typeof doc.slug !== 'string' || !doc.slug) {
      problems.push({ path, message: 'invalid_entity' });
      continue;
    }
    if (doc.version !== TRANSFER_FORMAT_VERSION) {
      problems.push({ path, message: 'unsupported_version' });
      continue;
    }
    const images: ArchiveEntity['images'] = {};
    let missing: string | null = null;
    const removedImages: string[] = [];
    for (const [slot, imagePath] of Object.entries(doc.images ?? {})) {
      if (imagePath == null) { removedImages.push(slot); continue; }
      const mime = typeof imagePath === 'string' ? mimeForImagePath(imagePath) : null;
      const bytes = typeof imagePath === 'string' ? files[imagePath] : undefined;
      if (!bytes || !mime) { missing = String(imagePath); break; }
      images[slot] = { bytes, mime };
    }
    const thumbnails: ArchiveEntity['thumbnails'] = {};
    if (!missing && doc.thumbnails && typeof doc.thumbnails === 'object') {
      for (const [slot, thumbPath] of Object.entries(doc.thumbnails)) {
        if (thumbPath == null) continue;
        const mime = typeof thumbPath === 'string' ? mimeForImagePath(thumbPath) : null;
        const bytes = typeof thumbPath === 'string' ? files[thumbPath] : undefined;
        if (!bytes || !mime) { missing = String(thumbPath); break; }
        thumbnails[slot] = { bytes, mime };
      }
    }
    if (missing) {
      problems.push({ path, message: 'missing_image' });
      continue;
    }
    entities.push({
      type: doc.type,
      slug: doc.slug,
      data: doc.data && typeof doc.data === 'object' && !Array.isArray(doc.data) ? doc.data : {},
      images,
      thumbnails,
      removedImages,
    });
  }
  return { entities, problems };
}

/** The body of the import request: the entity's own content under its slug. */
export function importPayload(entity: ArchiveEntity): Record<string, unknown> {
  return { ...entity.data, slug: entity.slug };
}

export interface TransferFailure {
  type: string;
  slug: string;
  message: string;
}

export interface TransferSummary {
  total: number;
  succeeded: number;
  failed: number;
  failures: TransferFailure[];
}

export function emptySummary(): TransferSummary {
  return { total: 0, succeeded: 0, failed: 0, failures: [] };
}

/** One entity's outcome, folded into the summary. */
export function recordOutcome(summary: TransferSummary, outcome: { type: string; slug: string; error?: string | null }): TransferSummary {
  const failed = typeof outcome.error === 'string';
  return {
    total: summary.total + 1,
    succeeded: summary.succeeded + (failed ? 0 : 1),
    failed: summary.failed + (failed ? 1 : 0),
    failures: failed ? [...summary.failures, { type: outcome.type, slug: outcome.slug, message: outcome.error as string }] : summary.failures,
  };
}

/**
 * Steps an operation counts its progress in: one per entity plus one per image
 * it moves. An export also reads each thumbnail (`thumbnails` on an
 * `ExportRecord`); an import uploads none, so an archive entity's are not counted.
 * An image an import removes (#3917) is a step too.
 */
export function stepsForEntities(
  entities: { images: Record<string, unknown>; type?: string; removedImages?: string[] }[],
): number {
  const filled = (m: Record<string, unknown> | undefined) => Object.values(m ?? {}).filter((v) => v != null && v !== '').length;
  const removed = (e: { type?: string; removedImages?: string[] }) =>
    imageSlotsToRemove({ type: e.type ?? '', removedImages: e.removedImages ?? [] }).length;
  return entities.reduce((n, e) => n + 1 + filled(e.images) + removed(e), 0);
}

export function stepsForExport(records: ExportRecord[]): number {
  return records.reduce((n, r) => n + 1 + imageSlotsToCollect(r).length + thumbnailSlotsToCollect(r).length, 0);
}

/** Progress as a whole percentage, 0 while nothing is known and never above 100. */
export function progressPercent(done: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.floor((done / total) * 100));
}

/**
 * #4029 — the inline item selection of one entity type. An operation moves the
 * items staff tick, never a whole type: the export lists the type's export
 * records (`GET /platform/transfer/<type>`, which for Exercises is the Base
 * Exercises only), the import lists the archive's entities of that type. The
 * page only draws these; what an item is called, what a search matches and what
 * Select all ticks is decided here.
 */
export interface TransferItem {
  slug: string;
  label: string;
  /** The lower-cased, accent-folded texts a search is matched against. */
  search: string[];
}

/** Lower-cased and accent-folded, for a search. */
export function foldText(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** The texts an entity's translations carry: a locale map of strings or of `{ name }` objects. */
function translationTexts(translations: unknown): string[] {
  if (!translations || typeof translations !== 'object' || Array.isArray(translations)) return [];
  const out: string[] = [];
  for (const value of Object.values(translations as Record<string, unknown>)) {
    if (typeof value === 'string') out.push(value);
    else if (value && typeof value === 'object' && typeof (value as { name?: unknown }).name === 'string') {
      out.push((value as { name: string }).name);
    }
  }
  return out;
}

/** What an item is called on screen: its name, else its code (a Payment Method), else its slug. */
export function transferItemLabel(slug: string, data: Record<string, unknown> | undefined): string {
  for (const key of ['name', 'code'] as const) {
    const value = data?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return slug;
}

export function transferItem(slug: string, data: Record<string, unknown> | undefined): TransferItem {
  const texts = [slug, transferItemLabel(slug, data), ...translationTexts(data?.translations)];
  return {
    slug,
    label: transferItemLabel(slug, data),
    search: Array.from(new Set(texts.map(foldText).filter(Boolean))),
  };
}

/** The selectable items of one type, ordered by label (then slug) so the list reads alphabetically. */
export function transferItems(entries: { slug: string; data?: Record<string, unknown> }[]): TransferItem[] {
  return entries
    .map((e) => transferItem(e.slug, e.data))
    .sort((a, b) => a.label.localeCompare(b.label) || a.slug.localeCompare(b.slug));
}

/** The items a search matches: every word of the query must appear in one of the item's texts. */
export function filterTransferItems(items: TransferItem[], query: string): TransferItem[] {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  return items.filter((item) => words.every((w) => item.search.some((text) => text.includes(w))));
}

/** True when every item the filter matches is selected (and it matches at least one). */
export function allMatchingSelected(matching: TransferItem[], selected: ReadonlySet<string>): boolean {
  return matching.length > 0 && matching.every((item) => selected.has(item.slug));
}

/**
 * Select all: ticks every item the active filter matches, and nothing it hides;
 * when they are all ticked already, the same control unticks them. A selection
 * outside the filter is kept either way.
 */
export function toggleAllMatching(matching: TransferItem[], selected: ReadonlySet<string>): Set<string> {
  const next = new Set(selected);
  const clear = allMatchingSelected(matching, selected);
  for (const item of matching) {
    if (clear) next.delete(item.slug); else next.add(item.slug);
  }
  return next;
}

/** The selection kept to the items that still exist (a reloaded list or another archive). */
export function pruneSelection(items: TransferItem[], selected: ReadonlySet<string>): Set<string> {
  const present = new Set(items.map((i) => i.slug));
  return new Set(Array.from(selected).filter((slug) => present.has(slug)));
}
