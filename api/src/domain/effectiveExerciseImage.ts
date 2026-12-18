import { ExerciseTables, LEGACY_EXERCISE_TABLES } from './exerciseTables';

/**
 * #1368 stage 4 — the image an exercise is shown with.
 *
 * An exercise's own image wins — since #1420 its male image, then its female one,
 * because there is no sex context here (the convention #1412 set for a muscle) —
 * and when it has none, the image of its primary muscle stands in. Nothing is stored: the muscle
 * image is read at query time (`PRIMARY_MUSCLE_IMAGES_SQL`) and this module is the
 * one place that decides precedence, so the raw fields stay the exercise's own
 * media (what the media editors upload and delete) and a muscle image is never
 * written onto, or deleted through, an exercise.
 *
 * Among several primary muscles that carry an image, the alphabetically first
 * name wins (case-folded), with the muscle id as the tie-break.
 */

export interface MuscleImageCandidate {
  id: number;
  name: string;
  image_url: string | null;
  image_thumbnail_url: string | null;
  image_male_url?: string | null;
  image_female_url?: string | null;
  image_male_thumbnail_url?: string | null;
  image_female_thumbnail_url?: string | null;
}

export interface EffectiveImage {
  effective_image_url: string | null;
  effective_image_thumbnail_url: string | null;
  /** #1704: the thumbnail shown in the male / female position, each falling back on its own to the primary muscle's image of that sex. */
  effective_image_male_thumbnail_url: string | null;
  effective_image_female_thumbnail_url: string | null;
  /** #2306: the full-size master of the male / female position, with the same per-position fallback (never a thumbnail). */
  effective_image_male_url: string | null;
  effective_image_female_url: string | null;
}

/** The principal muscles of exercise alias `alias` that have an image. */
export const primaryMuscleImagesSql = (alias = 'e', tables: ExerciseTables = LEGACY_EXERCISE_TABLES) => `
    (SELECT JSON_ARRAYAGG(JSON_OBJECT('id', pm.id, 'name', pm.name,
                                      'image_url', COALESCE(pm.image_male_url, pm.image_female_url),
                                      'image_thumbnail_url', IF(pm.image_male_url IS NOT NULL, pm.image_male_url_thumbnail, pm.image_female_url_thumbnail),
                                      'image_male_url', pm.image_male_url,
                                      'image_female_url', pm.image_female_url,
                                      'image_male_thumbnail_url', pm.image_male_url_thumbnail,
                                      'image_female_thumbnail_url', pm.image_female_url_thumbnail))
     FROM ${tables.muscles} pem
     JOIN muscles pm ON pm.id = pem.muscle_id
     WHERE pem.exercise_id = ${alias}.id AND pem.role = 'principal' AND COALESCE(pm.image_male_url, pm.image_female_url) IS NOT NULL) AS primary_muscle_images`;

function asCandidates(value: unknown): MuscleImageCandidate[] {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return []; }
  }
  return Array.isArray(v) ? (v as MuscleImageCandidate[]).filter((m) => m && m.image_url) : [];
}

/**
 * An exercise's own image fields. Each thumbnail is the one stored beside its
 * master (#4618), never derived from the master URL; a row with a master and no
 * stored thumbnail (an external link) reads a null thumbnail, which the apps
 * answer by showing the master.
 */
export interface OwnExerciseImages {
  image_male_url?: string | null;
  image_female_url?: string | null;
  image_male_thumbnail_url?: string | null;
  image_female_thumbnail_url?: string | null;
}

export function resolveEffectiveImage(own: OwnExerciseImages, muscles: unknown): EffectiveImage {
  const sorted = asCandidates(muscles).sort((a, b) => {
    const byName = String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase());
    return byName !== 0 ? byName : Number(a.id) - Number(b.id);
  });
  // #1704: each position falls back independently, to the first primary muscle carrying that sex's image.
  const male = own.image_male_url ? own.image_male_thumbnail_url ?? null
    : sorted.find((m) => m.image_male_thumbnail_url)?.image_male_thumbnail_url ?? null;
  const female = own.image_female_url ? own.image_female_thumbnail_url ?? null
    : sorted.find((m) => m.image_female_thumbnail_url)?.image_female_thumbnail_url ?? null;
  const maleMaster = own.image_male_url || (sorted.find((m) => m.image_male_url)?.image_male_url ?? null);
  const femaleMaster = own.image_female_url || (sorted.find((m) => m.image_female_url)?.image_female_url ?? null);
  const genders = {
    effective_image_male_thumbnail_url: male,
    effective_image_female_thumbnail_url: female,
    effective_image_male_url: maleMaster,
    effective_image_female_url: femaleMaster,
  };
  const ownUrl = own.image_male_url || own.image_female_url || null;
  if (ownUrl) {
    const ownThumbnail = own.image_male_url ? own.image_male_thumbnail_url : own.image_female_thumbnail_url;
    return { effective_image_url: ownUrl, effective_image_thumbnail_url: ownThumbnail ?? null, ...genders };
  }
  const first = sorted[0];
  return {
    effective_image_url: first?.image_url ?? null,
    effective_image_thumbnail_url: first?.image_thumbnail_url ?? null,
    ...genders,
  };
}

/** Adds the effective fields and drops the helper column from an exercise row. */
export function withEffectiveImage<T extends Record<string, any>>(row: T): Omit<T, 'primary_muscle_images'> & EffectiveImage {
  const { primary_muscle_images, ...rest } = row;
  return { ...rest, ...resolveEffectiveImage(row, primary_muscle_images) };
}

/**
 * SQL spelling of the same precedence for the read paths that project an
 * exercise's media inline (training plans, workout templates). The ordering is
 * the resolver's: case-folded name, then id. `resolveEffectiveImage()` is the
 * reference; `effective-exercise-image.unit.test.ts` pins both.
 */
// #1412: with no sex context the male image stands in, then the female one.
// #1540: a Members App read passes the member's sex and the order flips for 'female'.
export type ImageSex = 'male' | 'female';

/** The member-profile gender (`members.gender`) as the sex an exercise image is chosen for; anything but Woman reads as male (the no-context default). */
export function imageSexForGender(gender: string | null | undefined): ImageSex {
  return gender === 'Woman' ? 'female' : 'male';
}

const first = (alias: string, sex: ImageSex) =>
  sex === 'female' ? [`${alias}.image_female_url`, `${alias}.image_male_url`] : [`${alias}.image_male_url`, `${alias}.image_female_url`];

const primaryMuscleImageSql = (alias: string, column: 'image_url' | 'image_thumbnail_url', sex: ImageSex = 'male') => {
  const [m, o] = sex === 'female' ? ['female', 'male'] : ['male', 'female'];
  return `(SELECT ${column === 'image_url'
      ? `COALESCE(pm.image_${m}_url, pm.image_${o}_url)`
      : `IF(pm.image_${m}_url IS NOT NULL, pm.image_${m}_url_thumbnail, pm.image_${o}_url_thumbnail)`} FROM exercise_muscle_catalogue pem JOIN muscles pm ON pm.id = pem.muscle_id
     WHERE pem.exercise_id = ${alias}.id AND pem.role = 'principal' AND COALESCE(pm.image_male_url, pm.image_female_url) IS NOT NULL
     ORDER BY LOWER(pm.name), pm.id LIMIT 1)`;
};

export const effectiveImageUrlSql = (alias = 'e', sex: ImageSex = 'male') =>
  `COALESCE(${first(alias, sex).join(', ')}, ${primaryMuscleImageSql(alias, 'image_url', sex)})`;

/**
 * `<name>.mp4` → `<name>-thumbnail.webp` for the SQL expression `url`, NULL when
 * the URL does not end in `.mp4` (an external link has no derived companion). A
 * video's preview is still derived; an image's thumbnail is stored (#4618).
 */
const derivedVideoPosterSql = (url: string) =>
  `IF(${url} LIKE '%.mp4', CONCAT(LEFT(${url}, CHAR_LENGTH(${url}) - 4), '-thumbnail.webp'), NULL)`;

/**
 * The thumbnail of the image `effectiveImageUrlSql` picks: the exercise's own
 * stored thumbnail of the first sex that has a master (#4618 — never derived from
 * the master URL), else the primary muscle's.
 */
export const effectiveImageThumbnailUrlSql = (alias = 'e', sex: ImageSex = 'male') => {
  const [m, o] = sex === 'female' ? ['female', 'male'] : ['male', 'female'];
  return `IF(COALESCE(${first(alias, sex).join(', ')}) IS NULL,
      ${primaryMuscleImageSql(alias, 'image_thumbnail_url', sex)},
      IF(${alias}.image_${m}_url IS NOT NULL, ${alias}.image_${m}_thumbnail_url, ${alias}.image_${o}_thumbnail_url))`;
};

/** The video an exercise is shown with: the male one, else the female one (no sex context, #1412's convention). */
// #1527: a Members App read passes the member's sex and the order flips for 'female'; a single video plays whatever the sex.
export const effectiveVideoUrlSql = (alias = 'e', sex: ImageSex = 'male') =>
  sex === 'female' ? `COALESCE(${alias}.video_female_url, ${alias}.video_male_url)` : `COALESCE(${alias}.video_male_url, ${alias}.video_female_url)`;

/** That video's 256x256 preview thumbnail, derived from its URL: `<name>.mp4` → `<name>-thumbnail.webp`. */
export const effectiveVideoPosterSql = (alias = 'e', sex: ImageSex = 'male') =>
  derivedVideoPosterSql(effectiveVideoUrlSql(alias, sex));

/**
 * #3407 — the image of one sex position, as `resolveEffectiveImage()` decides it
 * for `effective_image_<sex>_url` / `_thumbnail_url` (#1704, #2306): the exercise's
 * own image of that sex, else the alphabetically first primary muscle's image of
 * that sex. Never the other sex's image, so a position with none reads NULL and
 * the two thumbnails a tree row draws are always the two sexes.
 */
const sexMuscleImageSql = (alias: string, sex: ImageSex, thumbnail: boolean) =>
  `(SELECT pm.image_${sex}_url${thumbnail ? '_thumbnail' : ''} FROM exercise_muscle_catalogue pem JOIN muscles pm ON pm.id = pem.muscle_id
     WHERE pem.exercise_id = ${alias}.id AND pem.role = 'principal' AND pm.image_${sex}_url IS NOT NULL
     ORDER BY LOWER(pm.name), pm.id LIMIT 1)`;

/** The full-size master shown for `sex` (never a thumbnail). */
export const genderImageUrlSql = (alias: string, sex: ImageSex) =>
  `COALESCE(${alias}.image_${sex}_url, ${sexMuscleImageSql(alias, sex, false)})`;

/** The 256x256 thumbnail shown for `sex`: the exercise's stored one (#4618), else the primary muscle's. */
export const genderImageThumbnailUrlSql = (alias: string, sex: ImageSex) =>
  `IF(${alias}.image_${sex}_url IS NULL, ${sexMuscleImageSql(alias, sex, true)}, ${alias}.image_${sex}_thumbnail_url)`;

const GENDER_IMAGE_FIELDS = (alias: string): [string, string][] => [
  ['exercise_image_male_url', genderImageUrlSql(alias, 'male')],
  ['exercise_image_female_url', genderImageUrlSql(alias, 'female')],
  ['exercise_image_male_thumbnail_url', genderImageThumbnailUrlSql(alias, 'male')],
  ['exercise_image_female_thumbnail_url', genderImageThumbnailUrlSql(alias, 'female')],
];

/** The four per-sex fields as `JSON_OBJECT` key/value pairs, for a tree read (no trailing comma). */
export const exerciseGenderImagePairsSql = (alias = 'e') =>
  GENDER_IMAGE_FIELDS(alias).map(([k, v]) => `'${k}', ${v}`).join(', ');

/** The four per-sex fields as select-list columns (no trailing comma). */
export const exerciseGenderImageColumnsSql = (alias = 'e') =>
  GENDER_IMAGE_FIELDS(alias).map(([k, v]) => `${v} AS ${k}`).join(', ');
