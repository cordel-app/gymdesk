// #1367 — the Home dashboard's pure UI rules: where each task and quick action
// leads. JSX-free so it can be asserted without a browser.
import { merchandisePurchaseHref, planGrantDeliveryPath, planMerchandiseHref, purchaseDeliveryPath, type MerchandiseOrigin } from './merchandiseDelivery';
import type { StaffReminder } from './staffReminders';

export type HomeTaskKey =
  | 'events_without_space'
  | 'events_without_trainer'
  | 'welcome_new_members'
  | 'access_to_review'
  | 'prebookings_released'
  | 'prebookings_without_balance'
  | 'events_with_waitlist'
  | 'payments_with_issues';

/**
 * #1754: the next `HH:00` or `HH:30` strictly after `now` (browser-local, the
 * zone the Calendar grid renders in). 10:10 → 10:30, 10:30 → 11:00, 23:45 →
 * 00:00 the next day.
 */
export function nextHalfHour(now: Date): Date {
  const d = new Date(now.getTime());
  d.setSeconds(0, 0);
  const m = d.getMinutes();
  if (now.getSeconds() === 0 && now.getMilliseconds() === 0 && (m === 0 || m === 30)) {
    d.setMinutes(m + 30);
  } else if (m < 30) {
    d.setMinutes(30);
  } else {
    d.setHours(d.getHours() + 1, 0, 0, 0);
  }
  return d;
}

/** The Quick Actions that lead somewhere, and where each one lands (#1754, #4746). */
export type QuickActionKey = 'add_member' | 'manage_member' | 'view_reminders' | 'review_payments';

export function quickActionHref(key: QuickActionKey, locale: string): string {
  switch (key) {
    case 'add_member': return `/${locale}/members?add=1`;
    case 'manage_member': return `/${locale}/members`;
    case 'view_reminders': return `/${locale}/reminders`;
    case 'review_payments': return taskHref('payments_with_issues', locale);
  }
}

/** Opens a class in the Calendar's own panel, where attendance is recorded. */
export function startClassHref(sessionId: number, locale: string): string {
  return `/${locale}/calendar?session=${sessionId}`;
}

/**
 * #4209: opens the Calendar on `date` (gym-local YYYY-MM-DD) with that exact
 * occurrence's panel open — the Professional Services Schedule's date links.
 */
export function calendarEventOnDateHref(sessionId: number, date: string, locale: string): string {
  return `/${locale}/calendar?session=${sessionId}&date=${date}`;
}

/** #4209: the `date` deep-link value, or null when it is not a real YYYY-MM-DD. */
export function parseCalendarDateParam(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? value : null;
}

/** #3096: the calendar icon opens the occurrence directly in Edit details. */
export function editClassHref(sessionId: number, locale: string): string {
  return `/${locale}/calendar?session=${sessionId}&edit=1`;
}

/** Start is offered only for a class that is still on the calendar and not yet held. */
export function canStartClass(status: string): boolean {
  return status === 'scheduled';
}

/**
 * The management screen a task leads to. The Members destinations carry the
 * very filter the task counts (`welcomed=false` is the `welcomed_at IS NULL`
 * predicate), so the list and the count cannot disagree.
 */
export function taskHref(key: HomeTaskKey, locale: string): string {
  switch (key) {
    case 'events_without_space':
    case 'events_without_trainer':
    case 'events_with_waitlist':
      return `/${locale}/calendar`;
    case 'welcome_new_members':
      return `/${locale}/members?welcomed=false`;
    case 'access_to_review':
      return `/${locale}/members?access_rights=to_be_reviewed`;
    case 'prebookings_released':
    case 'prebookings_without_balance':
      return `/${locale}/members`;
    case 'payments_with_issues':
      return `/${locale}/payments/billing-events?status=failed`;
  }
}

/** A member's record on the Members page, on the tab their services live in. */
export function memberHref(id: number, locale: string, tab = 'products_services'): string {
  return `/${locale}/members?member=${id}&tab=${tab}`;
}

/**
 * #4138: where a task's member sample opens. A member whose pre-booked sessions have
 * no balance is resolved on their Professional Services tab (balance and schedule).
 */
export function taskSampleHref(key: HomeTaskKey, memberId: number, locale: string): string {
  return key === 'prebookings_without_balance'
    ? memberHref(memberId, locale, 'professional_services')
    : memberHref(memberId, locale);
}

/** #4138: a sample's label — the name, then its detail and session count when it has them. */
export function taskSampleLabel(s: { name: string; detail?: string | null; sessions?: number }): string {
  if (!s.detail) return s.name;
  return s.sessions ? `${s.name} (${s.detail} × ${s.sessions})` : `${s.name} (${s.detail})`;
}

/**
 * #3569: a Billing Event listed on Home's pending payments card opens the
 * Member's Payments tab at that event (`billing_event`, read by `MemberPayments`).
 */
export function pendingEventHref(memberId: number, billingEventId: number, locale: string): string {
  return `${memberHref(memberId, locale, 'payments')}&billing_event=${billingEventId}`;
}

export const TASK_ACTION_KEY: Record<HomeTaskKey, 'action_review' | 'action_welcome' | 'action_view'> = {
  events_without_space: 'action_review',
  events_without_trainer: 'action_review',
  events_with_waitlist: 'action_review',
  welcome_new_members: 'action_welcome',
  access_to_review: 'action_review',
  prebookings_released: 'action_view',
  prebookings_without_balance: 'action_review',
  payments_with_issues: 'action_review',
};

/** The order Today's Tasks lists categories in: the ticket's A–F. */
export const TASK_ORDER: readonly HomeTaskKey[] = [
  'events_without_space',
  'events_without_trainer',
  'welcome_new_members',
  'access_to_review',
  'prebookings_released',
  'prebookings_without_balance',
  'events_with_waitlist',
  'payments_with_issues',
];

export interface HomeTask {
  key: HomeTaskKey;
  count: number;
  secondary?: number;
  samples?: { id: number; name: string; detail?: string | null; image_url?: string | null; image_thumbnail_url?: string | null; sessions?: number }[];
}

/** Server tasks in A–F order, with any zero-count one dropped (defence in depth). */
export function orderedTasks(tasks: HomeTask[]): HomeTask[] {
  return TASK_ORDER
    .map((k) => tasks.find((t) => t.key === k))
    .filter((t): t is HomeTask => !!t && t.count > 0);
}

/**
 * #3800: a member staff marked welcomed (Welcome or Ignore) leaves the
 * "welcome new members" task at once, before the refetch confirms it: the
 * sample is dropped and the count lowered by one. Called only after
 * `PUT /members/:id/welcomed` succeeded, so a failure never hides the task.
 */
export function withoutWelcomedMember(tasks: HomeTask[], memberId: number): HomeTask[] {
  return tasks.map((task) => {
    if (task.key !== 'welcome_new_members' || !task.samples?.some((s) => s.id === memberId)) return task;
    return { ...task, count: Math.max(0, task.count - 1), samples: task.samples.filter((s) => s.id !== memberId) };
  });
}

export interface HomeData {
  /** #2171: a random gym exercise image for the welcome banner, null when none. */
  welcome_image_url?: string | null;
  welcome_exercise_id?: number | null;
  /** Always today in the gym's zone (#1754: no date navigation). */
  date: string;
  today: string;
  time_zone: string;
  access: { members: boolean; classes: boolean; payments: boolean };
  cards: {
    active_members?: { count: number; joined_this_week: number };
    /** #4281: registered in the latest `days` gym-local days. */
    new_members?: { count: number; days: number };
    classes_today?: { count: number; total: number; waitlist_total: number };
    attendance?: { average_classes_per_member_per_week: number; weeks: number };
    outstanding_payments?: { count: number; amount: number; paid_count: number; currency: string };
  };
  /**
   * #4208: the gym's problem Billing Events (persisted Overdue or Failed), one entry per event,
   * oldest due first; `count` is every such event, `events` the first few.
   */
  problem_billing_events?: {
    count: number;
    events: {
      billing_event_id: number; member_id: number; member_name: string | null;
      /** #4645: who pays the event — the Member whose Payments tab lists it. */
      payer_member_id?: number;
      status: 'overdue' | 'failed'; billing_date: string; retry_count: number; max_retries: number | null; amount: number;
      /** #4915: the provider's message on the event's latest Payment Transaction; null when it has none. */
      failure_message?: string | null;
    }[];
  };
  /**
   * #3186 / #3681 stage 2: the members the Mandatory Products register reports as not up to date
   * (a Mandatory Product Missing, Expired or, #4875, Pending), with those Products. `count` is the members.
   */
  unpaid_mandatory_products?: {
    count: number;
    items: {
      member_id: number; name: string;
      /** #3699: the member's 256 × 256 photo; null when none (the Avatar draws initials). */
      image_thumbnail_url: string | null;
      products: {
        product_id: number; product_name: string; status: 'missing' | 'pending' | 'expired';
        /** Why an Expired Product is not covered when a current source of it is unpaid. */
        payment_status: 'failed' | 'pending' | 'overdue' | null;
      }[];
    }[];
  };
  tasks: HomeTask[];
  /** #4746: the pending reminders addressed to the caller that today shows. */
  reminders: StaffReminder[];
  classes?: { id: number; name: string; starts_at: string; ends_at: string; status: string; trainer_name: string | null; space_name: string | null; service_name: string | null; center_name: string | null; has_service: boolean; attendees: { booking_id: number; member_id: number | null; is_guest: boolean; remarks: string | null; name: string; image_url: string | null; last_attended: string | null }[]; capacity: number | null; booked_count: number; waitlist_count: number }[];
  /** #1984 stage 3: upcoming services with some, not all, places booked. */
  incomplete_classes?: {
    count: number;
    items: { event_id: number; event_name: string; starts_at: string; service_id: number; service_name: string; occupied: number; capacity: number; remaining: number; participants: string[] }[];
  };
  latest_members?: { id: number; name: string; image_url: string | null; created_at: string; plan_name: string | null }[];
  /**
   * #4206: every paid Merchandise purchase still awaiting delivery (Pending or Partially
   * Delivered), oldest purchase first; absent without the Members read.
   */
  merchandise_deliveries?: HomeMerchandiseDelivery[];
  /**
   * #4206 stage 3/4: every Merchandise a running plan includes still awaiting delivery, one row
   * per beneficiary (each its own grant); absent without the Members read.
   */
  plan_merchandise_deliveries?: HomePlanMerchandiseDelivery[];
}

export interface HomePlanMerchandiseDelivery {
  id: number;
  user_membership_id: number;
  member_id: number;
  member_name: string | null;
  product_id: number;
  product_name: string;
  granted_at: string | null;
  delivery_status: string;
  purchased_quantity: number;
  delivered_quantity: number;
  remaining_quantity: number;
  origin: 'plan';
  /** #4206 stage 5: a Promotion applied to the plan granted it. */
  grant_origin?: 'plan' | 'promotion';
  /** The plan's owner, whose Products tab holds the parent plan (the View target). */
  plan_owner_member_id: number;
}

/** One row of Home → Merchandise, whether it comes from a purchase or from a plan grant. */
export interface HomeMerchandiseRow {
  /** Unique across both origins (`purchase-<id>` / `plan-<id>`), the row's key and test id. */
  key: string;
  origin: MerchandiseOrigin;
  member_id: number;
  member_name: string;
  product_name: string;
  /** The purchase date or the date the plan granted it. */
  date: string | null;
  delivery_status: string;
  purchased_quantity: number;
  delivered_quantity: number;
  remaining_quantity: number;
  /** The resource's delivery routes (Deliver posts to `<path>/deliveries`). */
  delivery_path: string;
  /** View: the purchase in the member's Products tab, or the parent plan in its owner's. */
  view_href: string;
}

/**
 * #4206 stage 4 — Home → Merchandise's rows: the purchases first (oldest first, as the API orders
 * them), then each plan grant (oldest grant first), so a family plan granting three members a
 * T-shirt reads as three rows, one per beneficiary.
 */
export function homeMerchandiseRows(data: Pick<HomeData, 'merchandise_deliveries' | 'plan_merchandise_deliveries'>, locale: string): HomeMerchandiseRow[] {
  const purchases = (data.merchandise_deliveries ?? []).map((d): HomeMerchandiseRow => ({
    key: `purchase-${d.purchase_id}`,
    origin: 'purchase',
    member_id: d.member_id,
    member_name: d.member_name,
    product_name: d.product_name,
    date: d.purchased_at,
    delivery_status: d.delivery_status,
    purchased_quantity: d.purchased_quantity,
    delivered_quantity: d.delivered_quantity,
    remaining_quantity: d.remaining_quantity,
    delivery_path: purchaseDeliveryPath(d.member_id, d.purchase_id),
    view_href: merchandisePurchaseHref(d.member_id, d.purchase_id, locale),
  }));
  const grants = (data.plan_merchandise_deliveries ?? []).map((g): HomeMerchandiseRow => ({
    key: `plan-${g.id}`,
    origin: g.grant_origin === 'promotion' ? 'promotion' : 'plan',
    member_id: g.member_id,
    member_name: g.member_name ?? '—',
    product_name: g.product_name,
    date: g.granted_at,
    delivery_status: g.delivery_status,
    purchased_quantity: g.purchased_quantity,
    delivered_quantity: g.delivered_quantity,
    remaining_quantity: g.remaining_quantity,
    delivery_path: planGrantDeliveryPath(g.id),
    view_href: planMerchandiseHref(g.plan_owner_member_id, g.user_membership_id, g.id, locale),
  }));
  return [...purchases, ...grants];
}

export interface HomeMerchandiseDelivery {
  purchase_id: number;
  member_id: number;
  member_name: string;
  product_name: string;
  purchased_at: string | null;
  delivery_status: string;
  purchased_quantity: number;
  delivered_quantity: number;
  remaining_quantity: number;
}

// #4281 — the New members card's chart. The API decides every number
// (`GET /dashboard/home/membership-trends`); this only turns its months into the
// shared BarChart's bars, the secondary-coloured departures and the active line.

export interface MembershipTrendMonth {
  month: string;
  registrations: number;
  departures: number;
  active_on: string;
  active_members: number;
}

export interface MembershipTrends {
  today: string;
  time_zone: string;
  months: MembershipTrendMonth[];
}

export interface TrendLabels {
  registrations: string;
  departures: string;
  active: string;
  registrationsTip: (count: string) => string;
  departuresTip: (count: string) => string;
  activeTip: (count: string, date: string) => string;
}

/** `2026-10` as `10/2026`, or `2026-10` when the gym writes dates year first. */
export function trendMonthLabel(month: string, dateFormat: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return month;
  return dateFormat === 'YYYY-MM-DD' ? month : `${m[2]}/${m[1]}`;
}

export function membershipTrendChart(
  months: MembershipTrendMonth[],
  labels: TrendLabels,
  format: { month: (m: string) => string; number: (n: number) => string; date: (d: string) => string },
) {
  const category = (m: MembershipTrendMonth) => format.month(m.month);
  return {
    groups: [
      {
        id: 'registrations', name: labels.registrations, colorIndex: 0,
        bars: months.map((m) => ({ category: category(m), value: m.registrations, label: category(m), valueLabel: labels.registrationsTip(format.number(m.registrations)) })),
      },
      {
        id: 'departures', name: labels.departures, appearance: 'secondary' as const,
        bars: months.map((m) => ({ category: category(m), value: m.departures, label: category(m), valueLabel: labels.departuresTip(format.number(m.departures)) })),
      },
    ],
    line: {
      id: 'active', name: labels.active, colorIndex: 1,
      points: months.map((m) => ({
        value: m.active_members,
        label: format.date(m.active_on),
        valueLabel: labels.activeTip(format.number(m.active_members), format.date(m.active_on)),
      })),
    },
  };
}

/**
 * #4375: what the "Billing events requiring attention" card says above its rows.
 * The subtitle (`pending_sub`) only qualifies a non-zero count; with nothing to
 * list, the one empty-state line (`pending_empty`) is the card's only message,
 * so the two never say the same thing twice.
 */
export function pendingBillingEventsText(count: number, listed: number): { subtitle: boolean; empty: boolean } {
  return { subtitle: count > 0, empty: listed === 0 };
}
