/**
 * #4536: the I/O half of the Staff booking alerts (`domain/staffBookingAlerts.ts`
 * decides the type and the recipients). Called by the staff booking routes only
 * after their transaction has committed, so a refused or rolled-back change
 * alerts nobody; a failure here is logged and never fails the request, whose
 * booking change has already happened.
 */
import { db } from '../infra/db';
import { sendNotification } from '../infra/notifications';
import type { TenantContext } from '../infra/tenantContext';
import { loadCommunicationSender } from './communication-sender';
import { STAFF_BOOKING_ALERT_ICON, staffBookingAlertRecipients, type StaffBookingAlertType } from '../domain/staffBookingAlerts';

export async function sendStaffBookingAlerts(
  ctx: TenantContext,
  type: StaffBookingAlertType,
  memberIds: number[],
  event: { id: number; title: string | null; starts_at: string | Date | null },
): Promise<void> {
  if (memberIds.length === 0) return;
  try {
    const { rows } = await db.query<{ id: number; clerk_user_id: string | null }>(
      `SELECT id, clerk_user_id FROM members WHERE gym_id = ? AND id IN (${memberIds.map(() => '?').join(', ')})`,
      [ctx.gymId, ...memberIds],
    );
    // Keep the caller's order; a member the query did not find is not alerted.
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    const ordered = memberIds.map((id) => byId.get(Number(id))).filter((r): r is { id: number; clerk_user_id: string | null } => !!r);
    // The real person acting: under impersonation they are not the member.
    const actor = ctx.impersonatedUserId ? null : ctx.userId;
    const recipients = staffBookingAlertRecipients(ordered, actor);
    if (recipients.length === 0) return;
    const sender = await loadCommunicationSender(ctx);
    const payload = {
      title: event.title ?? '',
      ...(event.starts_at ? { starts_at: event.starts_at instanceof Date ? event.starts_at.toISOString() : String(event.starts_at) } : {}),
      ...sender,
      // #4602: the calendar icon, as a staff communication carries the one picked.
      icon: STAFF_BOOKING_ALERT_ICON,
    };
    for (const memberId of recipients) {
      sendNotification(ctx.gymId, memberId, type, 'session', event.id, payload);
    }
  } catch (err) {
    console.error('[notifications] staff booking alert failed:', err);
  }
}
