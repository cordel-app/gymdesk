/**
 * #2099 — the Member card's **Payments** tab, decided in one JSX-free place.
 *
 * The rows are `GET /payments/billing-events?member_id=` — the actual ledger,
 * whose `status` the API derives (`deriveBillingEventStatus()`). Nothing is
 * projected there any more (every future obligation is a persisted
 * `is_scheduled` row), so a simulation can never reach this tab; the tab only
 * decides which section a row belongs to and never recomputes a status.
 */

export interface PaymentsTabEvent {
  id: number | null;
  type?: 'real' | 'virtual';
  billing_date: string;
  created_at: string | null;
  amount: string | null;
  event_type: string;
  /** #3332: null when the event type records no payment. */
  status: string | null;
  plan_name: string | null;
}

/**
 * Statuses of an actual event that still awaits a settlement. Every other
 * status is resolved and listed under Past — `cancelled` included (#3435
 * stage 2): the API reports a cancelled event as `cancelled` even when it was
 * a persisted obligation (`ledgerEventStatus()`), and the tab hides none.
 */
export const UNRESOLVED_STATUSES = ['scheduled', 'failed', 'overdue', 'pending'] as const;

export function isUnresolvedEvent(status: string | null): boolean {
  return status != null && (UNRESOLVED_STATUSES as readonly string[]).includes(status);
}

/** Only persisted ledger rows are shown; a projected one (no id) never is. */
export function isActualEvent(ev: Pick<PaymentsTabEvent, 'id' | 'type'>): boolean {
  return ev.id != null && ev.type !== 'virtual';
}

/**
 * Unresolved events first (failed, then pending, then the scheduled ones soonest
 * first), everything else under Past Payments, newest first (#3573).
 */
export function splitPaymentsTabEvents(events: readonly PaymentsTabEvent[]): {
  unresolved: PaymentsTabEvent[];
  past: PaymentsTabEvent[];
} {
  const actual = events.filter(isActualEvent);
  const rank = (s: string | null) => (s === 'failed' || s === 'overdue' ? 0 : s === 'pending' ? 1 : 2);
  const unresolved = actual
    .filter((e) => isUnresolvedEvent(e.status))
    .sort((a, b) => rank(a.status) - rank(b.status) || (a.billing_date < b.billing_date ? -1 : a.billing_date > b.billing_date ? 1 : 0));
  const past = actual
    .filter((e) => !isUnresolvedEvent(e.status))
    .sort((a, b) => (a.billing_date < b.billing_date ? 1 : a.billing_date > b.billing_date ? -1 : (b.id ?? 0) - (a.id ?? 0)));
  return { unresolved, past };
}

/**
 * #3573 — the tab's two sections' initial open state. #2778's *Last billing
 * event* section is gone: its event is the first row of *Past Payments*, which
 * therefore starts open so that event stays on screen as it was.
 */
export const PAYMENTS_TAB_INITIAL_OPEN = { unresolved: true, past: true } as const;

/**
 * #2778 follow-up, kept by #3573 — the Billing Event row open when the tab
 * first loads: the newest past event (the first row of *Past Payments*), so its
 * Billing Event lines are read without a click. Nothing else starts open, and
 * no past events means none. `past` is `splitPaymentsTabEvents()`' (newest first).
 */
export function initialExpandedEventIds(past: readonly Pick<PaymentsTabEvent, 'id'>[]): number[] {
  const newest = past[0];
  return newest?.id != null ? [newest.id] : [];
}

/** The locale key (in `members`) a status reads under, `null` for an unknown one. */
export function paymentStatusKey(status: string | null): string | null {
  return status != null && ['paid', 'failed', 'pending', 'scheduled', 'waived'].includes(status) ? `payments_status_${status}` : null;
}

/** `StatusBadge`-style tone of a status; failed and scheduled stand out. */
export function paymentStatusTone(status: string | null): 'danger' | 'info' | 'warning' | 'success' | 'neutral' {
  switch (status) {
    case 'failed': return 'danger';
    case 'scheduled': return 'info';
    case 'pending': return 'warning';
    case 'paid': return 'success';
    default: return 'neutral';
  }
}

const EVENT_TYPES = [
  'payment_recorded', 'recurring_payment', 'failed_billing', 'waived_billing', 'charge_created',
  'adjustment', 'product_purchase', 'card_verification',
];

/** The locale key (in `members`) an event type reads under, `null` for an unknown one. */
export function paymentEventTypeKey(eventType: string): string | null {
  return EVENT_TYPES.includes(eventType) ? `payments_event_${eventType}` : null;
}

/**
 * #3569 — the Billing Event a link asks the tab to open (`?member=<id>&billing_event=<id>`,
 * from Home's pending payments card). Only for the Member the URL names, so a
 * second expanded card never reacts to it; anything unusable is `null`.
 */
export function focusEventIdFromSearch(search: string, memberId: number | string): number | null {
  const params = new URLSearchParams(search);
  if (String(params.get('member') ?? '') !== String(memberId)) return null;
  const id = Number(params.get('billing_event'));
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** #3569 — which of the tab's two sections lists the focused event (`null` when none does). */
export function focusedEventSection(
  id: number,
  sections: { unresolved: readonly Pick<PaymentsTabEvent, 'id'>[]; past: readonly Pick<PaymentsTabEvent, 'id'>[] },
): 'unresolved' | 'past' | null {
  if (sections.unresolved.some((e) => e.id === id)) return 'unresolved';
  if (sections.past.some((e) => e.id === id)) return 'past';
  return null;
}
