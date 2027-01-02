import { exerciseFactSql } from '../domain/exerciseFactSql';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { db } from '../infra/db';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { getRequestLocale } from '../infra/locale';
import { localizedExerciseNameExpr } from '../domain/exerciseTranslations';
import { localizedDescriptionExprs } from '../domain/exerciseDescriptionTranslations';
import { effectiveImageThumbnailUrlSql, effectiveImageUrlSql, effectiveVideoPosterSql, effectiveVideoUrlSql, imageSexForGender } from '../domain/effectiveExerciseImage';
import {
  defaultResultType, performedLogs, progressDays, sessionEntries,
  type AllowedResultType, type ProgressLog,
} from '../domain/exerciseProgress';
import { analyzeExercise, summarizeForMember } from '../domain/exerciseAnalysis';
import { SET_METRICS } from '../domain/exerciseMetrics';
import { setMetricPairsSql } from './exercise-log-entry';
import { resolveMemberId } from './me';

/**
 * #1224 — the Members App's **My Progress** tab, mounted at `/me/progress`.
 *
 * Every figure is derived on read by `domain/exerciseProgress.ts` and
 * `domain/exerciseAnalysis.ts` (#4914) from the
 * member's `exercise_logs` (with `exercise_log_sets` read-only for weight and
 * reps); nothing is stored. The history belongs to the member and the exercise,
 * never to a plan, so no plan status is consulted. The member is never named by
 * the request (`resolveMemberId()`) and every query constrains `(gym_id,
 * member_id)`.
 */
export const meProgressRouter = Router();

meProgressRouter.use(
  requireRole('member'),
  requireFeatureEnabled('training'),
  requireFeatureEnabled('member_web.my_products'),
  // #3731 stage 4: read only by My Training's Progress tab.
  requireFeatureEnabled('member_web.my_products.progress'),
);

export const json = (v: unknown): any => {
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } }
  return v;
};

const OTHER_SET_FIELDS = SET_METRICS.map((m) => m.field).filter((f) => f !== 'weight' && f !== 'reps');

export function toLog(r: any): ProgressLog {
  const sets = (json(r.sets) ?? []) as any[];
  const d = r.logged_date instanceof Date ? r.logged_date.toISOString().slice(0, 10) : String(r.logged_date).slice(0, 10);
  return {
    logged_date: d,
    duration_seconds: r.duration_seconds === null ? null : Number(r.duration_seconds),
    skipped: Boolean(r.skipped),
    sets: sets.map((s) => ({
      set_number: Number(s.set_number),
      set_count: Number(s.set_count ?? 1),
      weight: s.weight === null || s.weight === undefined ? null : Number(s.weight),
      reps: s.reps === null || s.reps === undefined ? null : Number(s.reps),
      // #4898 — the other metrics only when the set holds one.
      ...Object.fromEntries(OTHER_SET_FIELDS.filter((f) => s[f] !== null && s[f] !== undefined).map((f) => [f, Number(s[f])])),
    })),
  };
}

export const LOG_SELECT = `COALESCE(el.base_exercise_id, el.exercise_id) AS exercise_id, el.logged_date, el.duration_seconds, el.skipped,
  (SELECT JSON_ARRAYAGG(JSON_OBJECT('set_number', s.set_number, 'set_count', s.set_count, ${setMetricPairsSql('s')}))
     FROM exercise_log_sets s WHERE s.exercise_log_id = el.id AND s.gym_id = el.gym_id) AS sets`;

export const allowedTypesSql = `(SELECT JSON_ARRAYAGG(JSON_OBJECT('id', rt.id, 'slug', rt.slug, 'name', rt.name))
   FROM exercise_allowed_result_type_catalogue ar JOIN result_types rt ON rt.id = ar.result_type_id
   WHERE ar.exercise_id = e.id) AS allowed_result_types`;

async function memberSex(gymId: string, memberId: number) {
  const { rows } = await db.query('SELECT gender FROM members WHERE id = ? AND gym_id = ?', [memberId, gymId]);
  return imageSexForGender(rows[0]?.gender);
}

meProgressRouter.get('/exercises', async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    let memberId: number;
    try { memberId = await resolveMemberId(gymId, ctx); } catch { return res.json([]); }
    const sex = await memberSex(gymId, memberId);
    const { rows: logRows } = await db.query(
      `SELECT ${LOG_SELECT} FROM exercise_logs el WHERE el.gym_id = ? AND el.member_id = ?`,
      [gymId, memberId],
    );
    const byExercise = new Map<number, ProgressLog[]>();
    for (const r of logRows) {
      const list = byExercise.get(Number(r.exercise_id)) ?? [];
      list.push(toLog(r));
      byExercise.set(Number(r.exercise_id), list);
    }
    if (byExercise.size === 0) return res.json([]);
    const ids = [...byExercise.keys()];
    const { rows: exRows } = await db.query(
      `SELECT e.id, ${localizedExerciseNameExpr('e', getRequestLocale(req))},
              ${effectiveImageUrlSql('e', sex)} AS image_url,
              ${effectiveImageThumbnailUrlSql('e', sex)} AS image_thumbnail_url,
              ${effectiveVideoUrlSql('e', sex)} AS video_url,
              ${effectiveVideoPosterSql('e', sex)} AS video_thumbnail_url,
              ${allowedTypesSql},
              ${localizedDescriptionExprs('e', getRequestLocale(req))}, ${exerciseFactSql('e', 'category')} AS category, ${exerciseFactSql('e', 'equipment')} AS equipment,
              (SELECT JSON_ARRAYAGG(mm.slug) FROM (SELECT DISTINCT em.exercise_id, m.slug FROM exercise_muscles em JOIN muscles m ON m.id = em.muscle_id) mm WHERE mm.exercise_id = e.id) AS muscles,
              (SELECT JSON_ARRAYAGG(mm.slug) FROM (SELECT DISTINCT em.exercise_id, m.slug FROM exercise_muscles em JOIN muscles m ON m.id = em.muscle_id WHERE em.role = 'principal') mm WHERE mm.exercise_id = e.id) AS primary_muscles
       FROM exercise_catalogue e WHERE e.id IN (${ids.map(() => '?').join(',')}) AND (e.gym_id = ? OR e.gym_id IS NULL)`,
      [...ids, gymId],
    );
    const out = exRows.map((ex: any) => {
      const allowed: AllowedResultType[] = (json(ex.allowed_result_types) ?? []).map((a: any) => ({ id: Number(a.id), slug: a.slug }));
      const exLogs = byExercise.get(Number(ex.id)) ?? [];
      // #2284 — the most recent *performed* date (a skipped log is not a day).
      const performed = exLogs.filter((l) => !l.skipped).map((l) => l.logged_date).sort();
      return {
        exercise_id: Number(ex.id),
        exercise_name: ex.exercise_name,
        image_url: ex.image_url ?? null,
        image_thumbnail_url: ex.image_thumbnail_url ?? null,
        // #2321 — the member's-sex video (the other one when only one exists).
        video_url: ex.video_url ?? null,
        video_thumbnail_url: ex.video_thumbnail_url ?? null,
        last_logged_date: performed.length ? performed[performed.length - 1] : null,
        short_description: ex.display_short_description ?? null,
        description: ex.display_description ?? null,
        category: ex.category ?? null,
        equipment: ex.equipment ?? null,
        muscles: ((json(ex.muscles) ?? []) as string[]).slice().sort(),
        // #2379 — the principal subset, so a viewer lists it apart from the secondary muscles.
        primary_muscles: ((json(ex.primary_muscles) ?? []) as string[]).slice().sort(),
        ...summarizeForMember(byExercise.get(Number(ex.id)) ?? [], allowed),
      };
    }).filter((ex: any) => ex.days_exercised > 0)
      .sort((a: any, b: any) => String(a.exercise_name).localeCompare(String(b.exercise_name)));
    res.json(out);
  } catch (err) { next(err); }
});

meProgressRouter.get('/exercises/:exerciseId', async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const exerciseId = Number(req.params.exerciseId);
  if (!Number.isInteger(exerciseId) || exerciseId < 1) return res.status(400).json({ error: 'Invalid exercise id' });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows: logRows } = await db.query(
      `SELECT ${LOG_SELECT} FROM exercise_logs el
       WHERE el.gym_id = ? AND el.member_id = ? AND COALESCE(el.base_exercise_id, el.exercise_id) = ?`,
      [gymId, memberId, exerciseId],
    );
    if (logRows.length === 0) return res.status(404).json({ error: 'No progress for this exercise' });
    const { rows: exRows } = await db.query(
      `SELECT e.id, ${localizedExerciseNameExpr('e', getRequestLocale(req))}, ${allowedTypesSql}
       FROM exercise_catalogue e WHERE e.id = ? AND (e.gym_id = ? OR e.gym_id IS NULL)`,
      [exerciseId, gymId],
    );
    if (exRows.length === 0) return res.status(404).json({ error: 'Exercise not found' });
    const allowed: AllowedResultType[] = (json(exRows[0].allowed_result_types) ?? []).map((a: any) => ({ id: Number(a.id), slug: a.slug }));
    const logs = logRows.map(toLog);
    res.json({
      exercise_id: exerciseId,
      exercise_name: exRows[0].exercise_name,
      ...summarizeForMember(logs, allowed),
      // #4914 — the views, and the records, the detail lets the member choose between.
      analysis: analyzeExercise(logs, allowed),
      // #4898 — `entries`: everything each day recorded, whichever metrics the exercise has now.
      days: progressDays(logs, defaultResultType(allowed)).map((d) => ({
        ...d, entries: sessionEntries(performedLogs(logs).filter((l) => l.logged_date === d.logged_date)),
      })),
    });
  } catch (err) { next(err); }
});
