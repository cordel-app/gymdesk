/**
 * #4729: which Workout Templates a Training Plan Template may link to. The one
 * rule the editor's selector and the route that adds the link both read, so
 * every workout offered is one the API accepts.
 *
 * A gym links its own active templates only: a System one reaches it by import
 * (#3335, #3337). A Base Training Plan Template links active System ones only.
 * The rule decides new links; a link that already exists is never re-judged.
 */
export interface WorkoutTemplateScope { sql: string; params: string[] }

/** The owner half: a gym's own templates, or the System ones for `null`. */
export function workoutTemplateOwnerScope(alias: string, gymId: string | null): WorkoutTemplateScope {
  return gymId === null
    ? { sql: `${alias}.gym_id IS NULL AND ${alias}.deleted_at IS NULL`, params: [] }
    : { sql: `${alias}.gym_id = ? AND ${alias}.deleted_at IS NULL`, params: [gymId] };
}

/** The owner half plus Active: what a new link accepts. */
export function assignableWorkoutTemplateScope(alias: string, gymId: string | null): WorkoutTemplateScope {
  const owner = workoutTemplateOwnerScope(alias, gymId);
  return { sql: `${owner.sql} AND ${alias}.status = 'active'`, params: owner.params };
}
