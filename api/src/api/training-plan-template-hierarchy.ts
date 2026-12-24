import { effectiveImageUrlSql, effectiveImageThumbnailUrlSql, exerciseGenderImagePairsSql, effectiveVideoPosterSql, effectiveVideoUrlSql } from '../domain/effectiveExerciseImage';
import { localizedExerciseNameSql } from '../domain/exerciseTranslations';
import { TEMPLATE_DAY_COUNT_SQL } from '../domain/trainingPlanTemplateDays';
import { db } from '../infra/db';
import type { SupportedLocale } from '../infra/locale';

/**
 * #3933: the one read of a Training Plan Template's workout tree, shared by the
 * gym router (`GET /training-plan-templates/:id/hierarchy`) and Cordel's
 * (`GET /platform/training-plan-templates/:id/hierarchy`), so both pages render
 * the same `TrainingPlanTree` from the same shape. Each router supplies only its
 * scope: a gym reads its own and the System rows, the platform the System rows.
 */
export interface HierarchyScope { sql: string; params: unknown[] }

export const GYM_HIERARCHY_SCOPE = (gymId: string): HierarchyScope => ({
  sql: '(tpt.gym_id = ? OR tpt.gym_id IS NULL)', params: [gymId],
});
export const BASE_HIERARCHY_SCOPE: HierarchyScope = { sql: 'tpt.gym_id IS NULL', params: [] };

/**
 * #4730: `JSON_ARRAYAGG` over a pre-sorted derived table has no guaranteed order (the
 * optimiser may drop the inner ORDER BY and follow an index), and the editor saves the
 * order it was given, so each level is put in `position` order here.
 */
export function inPositionOrder<T extends { position: number }>(items: T[] | null): T[] | null {
  return items && [...items].sort((a, b) => a.position - b.position);
}

export async function loadTemplateHierarchy(id: string, scope: HierarchyScope, locale: SupportedLocale): Promise<unknown | null> {
  const { rows } = await db.query(
      `SELECT tpt.id, tpt.name, tpt.status, ${TEMPLATE_DAY_COUNT_SQL} AS num_days,
        (SELECT JSON_ARRAYAGG(item) FROM (
          SELECT JSON_OBJECT(
              'id', j.id, 'position', j.position, 'scheduled_weekday', j.scheduled_weekday, 'numbered_day', j.numbered_day,
              'workout_template_id', j.workout_template_id, 'workout_template_name', wt.name,
              'blocks', (SELECT JSON_ARRAYAGG(item) FROM (
                SELECT JSON_OBJECT(
                    'id', b.id, 'position', b.position, 'name', b.name, 'description', b.description,
                    'type', b.type, 'rounds', b.rounds,
                    'duration_seconds', b.duration_seconds, 'work_seconds', b.work_seconds, 'rest_seconds', b.rest_seconds,
                    'is_optional', b.is_optional, 'notes', b.notes, 'result_unit', b.result_unit,
                    'exercises', (SELECT JSON_ARRAYAGG(item) FROM (
                      SELECT JSON_OBJECT(
                          'id', wte.id, 'position', wte.position, 'exercise_id', COALESCE(wte.base_exercise_id, wte.exercise_id),
                          'exercise_name', ${localizedExerciseNameSql('e', locale)},
                          'exercise_image_url', ${effectiveImageUrlSql('e')}, 'exercise_image_thumbnail_url', ${effectiveImageThumbnailUrlSql('e')}, ${exerciseGenderImagePairsSql('e')}, 'exercise_video_url', ${effectiveVideoUrlSql('e')}, 'exercise_video_thumbnail_url', ${effectiveVideoPosterSql('e')},
                          'min_reps', wte.min_reps, 'max_reps', wte.max_reps,
                          'sets', wte.sets, 'rest_seconds', wte.rest_seconds, 'tempo', wte.tempo,
                          'result_type_id', wte.result_type_id, 'result_type_slug', rt.slug, 'result_type_name', rt.name,
                          'target_value', wte.target_value, 'min_value', wte.min_value, 'max_value', wte.max_value,
                          'unit', wte.unit) AS item
                      FROM workout_template_exercises wte
                      JOIN exercise_catalogue e ON e.id = COALESCE(wte.base_exercise_id, wte.exercise_id)
                      LEFT JOIN result_types rt ON rt.id = wte.result_type_id
                      WHERE wte.workout_template_block_id = b.id AND wte.deleted_at IS NULL
                      ORDER BY wte.position
                    ) t3)
                  ) AS item
                FROM workout_template_blocks b WHERE b.workout_template_id = wt.id AND b.deleted_at IS NULL
                ORDER BY b.position
              ) t2)
            ) AS item
          FROM training_plan_template_workouts j JOIN workout_templates wt ON wt.id = j.workout_template_id
          WHERE j.training_plan_template_id = tpt.id
          ORDER BY j.position
        ) t1) AS workouts
       FROM training_plan_templates tpt WHERE tpt.id = ? AND ${scope.sql} AND tpt.status != 'deleted'`,
      [id, ...scope.params],
  );
  if (!rows[0]) return null;
  return {
    ...rows[0],
    workouts: inPositionOrder((rows[0].workouts as any[] | null)?.map((w) => ({
      ...w,
      blocks: inPositionOrder((w.blocks as any[] | null)?.map((b) => ({ ...b, exercises: inPositionOrder(b.exercises) })) ?? null),
    })) ?? null),
  };
}
