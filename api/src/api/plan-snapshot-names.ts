import { db, type Tx } from '../infra/db';
import { currentRequestLocale } from '../infra/requestChannel';
import { TRANSLATABLE_LOCALES } from '../infra/locale';
import { localizePlanNames } from './product-translations';
import { snapshotPlanDescriptionSql, snapshotPlanNameSql } from '../domain/planDisplayName';

/**
 * #3985 — a plan snapshot's own copy of its Membership Plan's Name and Description, in every
 * language (`plan_snapshots.plan_name` / `plan_description`, the base-locale values and the
 * fallback, and `plan_snapshot_translations`, migration 539). The one writer and the one reader:
 *
 * - `freezePlanSnapshotNames()` copies the Plan's current values onto a snapshot written from it
 *   (`addPlanSnapshotToProductSet()`), replacing what it held;
 * - `copyPlanSnapshotNames()` gives a snapshot copy its source's translations
 *   (`copyPlanSnapshotToVersion()` copies the two columns in its own INSERT … SELECT);
 * - `localizeSnapshotPlanNames()` writes the snapshot's name (and description, where the row
 *   carries one) into an assignment read's own `plan_name` / `plan_description`, in the request's
 *   language: that locale's stored translation, else the snapshot's fallback name (English, else
 *   the first language alphabetically, #4362 stage 2's `snapshotPlanNameSql()`).
 *
 * A later edit of the Plan therefore moves nothing a snapshot shows. A row whose snapshot holds no
 * frozen name (a hand-written test snapshot, a Plan missing at backfill) keeps #3983's live read.
 */

/** Freezes the Plan's current Name, Description and translations onto `snapshotId`. */
export async function freezePlanSnapshotNames(tx: Tx, gymId: string, snapshotId: number, membershipPlanId: number): Promise<void> {
  await tx.query(
    `UPDATE plan_snapshots s JOIN membership_plans mp ON mp.id = ? AND mp.gym_id = s.gym_id
        SET s.plan_name = mp.name, s.plan_description = mp.description
      WHERE s.id = ? AND s.gym_id = ?`,
    [membershipPlanId, snapshotId, gymId]);
  await tx.query('DELETE FROM plan_snapshot_translations WHERE plan_snapshot_id = ?', [snapshotId]);
  await tx.query(
    `INSERT INTO plan_snapshot_translations (plan_snapshot_id, locale, gym_id, name, description)
     SELECT ?, t.locale, ?, t.name, t.description
       FROM membership_plan_translations t
       JOIN membership_plans mp ON mp.id = t.membership_plan_id AND mp.gym_id = ?
      WHERE t.membership_plan_id = ?`,
    [snapshotId, gymId, gymId, membershipPlanId]);
}

/** Gives a snapshot copy the translations its source holds (the two columns travel in the copy's INSERT). */
export async function copyPlanSnapshotNames(tx: Tx, fromSnapshotId: number, toSnapshotId: number): Promise<void> {
  await tx.query(
    `INSERT IGNORE INTO plan_snapshot_translations (plan_snapshot_id, locale, gym_id, name, description)
     SELECT ?, locale, gym_id, name, description FROM plan_snapshot_translations WHERE plan_snapshot_id = ?`,
    [toSnapshotId, fromSnapshotId]);
}

type SnapshotNamed = { membership_plan_id?: unknown; plan_name?: string | null; plan_description?: string | null };

/**
 * Localizes each row's `plan_name` (and `plan_description`, only where the row has that key) from
 * the plan snapshot named by `snapshotKey`. One query for all the rows. Rows with no snapshot, or a
 * snapshot that froze no name, go through #3983's `localizePlanNames()` unchanged.
 */
export async function localizeSnapshotPlanNames<R extends SnapshotNamed>(
  rows: R[], opts: { snapshotKey?: string; locale?: string | null } = {},
): Promise<R[]> {
  const key = opts.snapshotKey ?? 'current_plan_snapshot_id';
  const locale = opts.locale !== undefined ? opts.locale : currentRequestLocale();
  const translatable = !!locale && (TRANSLATABLE_LOCALES as string[]).includes(locale);
  const ids = [...new Set(rows.map((r) => Number((r as any)[key])).filter((id) => Number.isInteger(id) && id > 0))];
  const frozen = new Map<number, { name: string; description: string | null }>();
  if (ids.length > 0) {
    const { rows: snaps } = await db.query<any>(
      `SELECT s.id, ${snapshotPlanNameSql('s')} AS plan_name, ${snapshotPlanDescriptionSql('s')} AS plan_description,
              t.name AS t_name, t.description AS t_description
         FROM plan_snapshots s
         LEFT JOIN plan_snapshot_translations t ON t.plan_snapshot_id = s.id AND t.locale = ?
        WHERE s.id IN (${ids.map(() => '?').join(',')}) AND s.plan_name IS NOT NULL`,
      [translatable ? locale : '', ...ids]);
    for (const s of snaps) {
      const tName = typeof s.t_name === 'string' && s.t_name.trim() ? s.t_name : null;
      const tDesc = typeof s.t_description === 'string' && s.t_description.trim() ? s.t_description : null;
      frozen.set(Number(s.id), { name: tName ?? s.plan_name, description: tDesc ?? s.plan_description ?? null });
    }
  }
  const live: R[] = [];
  const out = rows.map((r) => {
    const f = frozen.get(Number((r as any)[key]));
    if (!f) { live.push(r); return r; }
    const next: R = { ...r, plan_name: f.name };
    if ('plan_description' in r) next.plan_description = f.description;
    return next;
  });
  if (live.length === 0) return out;
  const localized = await localizePlanNames(live, opts.locale !== undefined ? opts.locale : currentRequestLocale());
  const byRow = new Map(live.map((r, i) => [r, localized[i]]));
  return out.map((r) => byRow.get(r) ?? r);
}
