import { db, Tx } from '../infra/db';
import { eventPayerSql } from './payer-resolution';

type Q = Pick<Tx, 'query'> | typeof db;

/** One still-owed Billing Event, as the Family tab's confirmation dialogs list it. */
export interface PendingPaymentJson {
  billing_event_id: number;
  /** The event's stored name, else its first line's; null when it has neither. */
  name: string | null;
  /** The event's own amount (`billing_events.amount`), a two-decimal string, in euros. */
  amount: string;
  billing_date: string | null;
  status: string | null;
}

/** The payments a member keeps owing through a family change, with their total. */
export interface PendingPaymentsJson {
  payer_member_id: number;
  payer_name: string;
  items: PendingPaymentJson[];
  /** Sum of `items[].amount`, a two-decimal string. */
  total: string;
}

const dateOnly = (v: unknown): string | null =>
  v == null ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);

const toCents = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const fromCents = (c: number) => (c / 100).toFixed(2);

/**
 * #4645 stage 4 (§7) — the payments `payerMemberId` owes **now**, read for the Family tab's
 * Remove member and Add member (transfer) dialogs: every Billing Event whose payer
 * (`eventPayerSql()`: the recorded `payer_member_id`, else the current resolution) is them, that
 * is not cancelled or expired, has no completed payment, and is due — `pending` (an attempt in
 * flight), `failed`, `overdue`, or a `scheduled` (or unstatused legacy) obligation dated today or
 * earlier. A future scheduled charge is left out: a family change regenerates the future billing
 * of what it moves, so it is not a debt either side carries through the change. Nothing is written.
 */
export async function loadPendingPayments(
  q: Q, gymId: string, payerMemberId: number, today: string,
): Promise<PendingPaymentsJson | null> {
  const { rows: who } = await q.query<{ name: string }>(
    'SELECT name FROM members WHERE id = ? AND gym_id = ?', [payerMemberId, gymId]);
  if (!who[0]) return null;
  const { rows } = await q.query<{
    id: number; name: string | null; amount: string | number; billing_date: unknown; status: string | null;
  }>(
    `SELECT be.id, COALESCE(be.name, (SELECT bl.item_name FROM billing_event_lines bl
                                        WHERE bl.billing_event_id = be.id ORDER BY bl.id LIMIT 1)) AS name,
            be.amount, be.billing_date, be.status
       FROM billing_events be
      WHERE be.gym_id = ? AND ${eventPayerSql('be')} = ?
        AND be.cancelled_at IS NULL AND be.expired_at IS NULL
        AND (be.status IN ('pending', 'failed', 'overdue')
             OR (be.status = 'scheduled' AND be.billing_date <= ?)
             OR (be.status IS NULL AND be.event_type IN ('charge_created', 'failed_billing')
                 AND (be.billing_date IS NULL OR be.billing_date <= ?)))
        AND NOT EXISTS (SELECT 1 FROM payment_requests pr
                         WHERE pr.billing_event_id = be.id AND pr.status = 'completed')
      ORDER BY COALESCE(be.billing_date, DATE(be.created_at)), be.id`,
    [gymId, payerMemberId, today, today]);
  const items = rows.map((r) => ({
    billing_event_id: Number(r.id),
    name: r.name ?? null,
    amount: fromCents(toCents(r.amount)),
    billing_date: dateOnly(r.billing_date),
    status: r.status ?? null,
  }));
  return {
    payer_member_id: payerMemberId,
    payer_name: who[0].name,
    items,
    total: fromCents(items.reduce((s, i) => s + toCents(i.amount), 0)),
  };
}
