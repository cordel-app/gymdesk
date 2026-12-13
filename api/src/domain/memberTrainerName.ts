/**
 * #4372 — the name the Members App shows for a trainer: their first (given)
 * name only, never the surnames. One place decides it, so the Calendar, the
 * event details, My Bookings, My Next Bookings, the trainer filter and the
 * booking reminder cannot word one trainer two ways.
 *
 * The answer is the linked Staff record's own `first_name` (so a given name of
 * two words, `María José`, stays whole), else the first word of the
 * `gym_memberships.name` snapshot the reads joined before — the rule
 * `senderFirstName()` already applies to a staff communication's sender — for
 * a login with no Staff record. A blank or missing name answers `NULL`, which
 * every Members App surface already renders as "no trainer line" (#981).
 *
 * Display only: nothing stored, nothing an admin surface reads, and the
 * trainer's identity (`trainer_membership_id`) is untouched.
 */
export function memberTrainerNameSql(membershipAlias: string): string {
  const gm = membershipAlias;
  return `COALESCE(
    (SELECT NULLIF(TRIM(s_tn.first_name), '') FROM staff s_tn
      WHERE s_tn.gym_membership_id = ${gm}.id AND s_tn.gym_id = ${gm}.gym_id
      ORDER BY s_tn.deleted_at IS NULL DESC, s_tn.id DESC LIMIT 1),
    NULLIF(SUBSTRING_INDEX(TRIM(${gm}.name), ' ', 1), '')
  )`;
}
