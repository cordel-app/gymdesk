/**
 * #3803: the I/O half of a staff communication's sender. Every sender of a
 * `staff_message` (one Member, an event's booked Members, a mass
 * communication) writes these fields into the payload, so the Members App can
 * identify the person who wrote the alert.
 */
import { db } from '../infra/db';
import type { TenantContext } from '../infra/tenantContext';
import { communicationSenderFields, senderFirstName } from '../domain/staffCommunication';

/** The acting user's Staff record in this gym, or `null` when there is none. */
async function senderStaffId(gymId: string, gymMembershipId: number | null): Promise<number | null> {
  if (!gymMembershipId) return null;
  const { rows } = await db.query<{ id: number }>(
    'SELECT id FROM staff WHERE gym_id = ? AND gym_membership_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 1',
    [gymId, gymMembershipId],
  );
  return rows.length > 0 ? Number(rows[0].id) : null;
}

export async function loadCommunicationSender(ctx: TenantContext) {
  return communicationSenderFields({
    firstName: senderFirstName(ctx.actorName),
    staffId: await senderStaffId(ctx.gymId, ctx.gymMembershipId),
  });
}

export interface AlertSender {
  first_name: string | null;
  image_url: string | null;
  image_thumbnail_url: string | null;
}

/** The current thumbnails of the given Staff members, keyed by id (one query). */
export async function loadSenderImages(gymId: string, staffIds: number[]): Promise<Map<number, { image_url: string | null; image_thumbnail_url: string | null }>> {
  const ids = [...new Set(staffIds)];
  const out = new Map<number, { image_url: string | null; image_thumbnail_url: string | null }>();
  if (ids.length === 0) return out;
  const { rows } = await db.query<{ id: number; image_url: string | null; image_thumbnail_url: string | null }>(
    `SELECT id, image_url, image_thumbnail_url FROM staff WHERE gym_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
    [gymId, ...ids],
  );
  for (const r of rows) out.set(Number(r.id), { image_url: r.image_url, image_thumbnail_url: r.image_thumbnail_url });
  return out;
}
