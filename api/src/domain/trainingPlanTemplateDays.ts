/**
 * #4728: how many days a Training Plan Template covers is read from its workouts,
 * never entered. Distinct weekdays plus distinct numbered days (#4719), at most 7;
 * a workout on All Days (neither column set, #1709) makes it 7, and a template with
 * no workouts covers 0. Every read reports it as `num_days`, over the row's stored
 * column of that name (migration 482), which nothing reads or writes any more.
 *
 * Expects the template aliased as `tpt`.
 */
export const TEMPLATE_DAY_COUNT_SQL = `(SELECT IF(COALESCE(SUM(dj.scheduled_weekday IS NULL AND dj.numbered_day IS NULL), 0) > 0, 7,
                LEAST(7, COUNT(DISTINCT dj.scheduled_weekday) + COUNT(DISTINCT dj.numbered_day)))
           FROM training_plan_template_workouts dj WHERE dj.training_plan_template_id = tpt.id)`;

/** What a gym copy takes from its System template on "Resync with System" (#3334). */
export interface TemplateSyncFields {
  name: string;
  description: string | null;
}

/**
 * The fields of a gym copy that differ from its System template. The workouts are
 * the gym's own once imported, and so is the day count that comes from them.
 */
export function templateResyncChanges(copy: TemplateSyncFields, base: TemplateSyncFields): (keyof TemplateSyncFields)[] {
  const changed: (keyof TemplateSyncFields)[] = [];
  if (copy.name !== base.name) changed.push('name');
  if ((copy.description ?? null) !== (base.description ?? null)) changed.push('description');
  return changed;
}

/** `source` reported on a gym row: `system` when it was imported/cloned from a System template. */
export type TemplateSource = 'system' | 'custom';
export function templateSource(clonedFromId: number | null | undefined): TemplateSource {
  return clonedFromId != null ? 'system' : 'custom';
}
