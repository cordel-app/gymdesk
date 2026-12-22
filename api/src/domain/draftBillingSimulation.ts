// #1867 stage 2 — the Draft ProductSet's **complete** Billing Event Simulation.
//
// `GET /product-sets/:id/billing-event-simulation` is the single source of the
// projected schedule (the owner's answer on the ticket): the Draft's recurring
// plan and Products come from the engine (`assignmentBillingEventSimulation.ts`)
// and this module adds the two things the engine's forecast cannot know:
//
//   * the **initial payment** — what committing the Draft asks for today
//     (`commitCharge()`, the one function Save & Pay charges from). For a first
//     version it is the engine's own first event, so the group already exists
//     and is only *marked*; for a version replacing a running one it is a delta
//     against the previous version, so it **replaces** the group on that date
//     rather than being added to it. Either way it is counted once.
//   * the member's **one-off purchases still to be paid** (`draft` and
//     `pending_payment` rows): one-offs are paid at purchase, never scheduled,
//     so they land on today's group.
//
// Pure: no reads, nothing persisted, nothing charged.

import {
  BillingEventDate,
  BillingEventLine,
  BillingEventSimulationResult,
} from './billingEventSimulation';
import type { SimulationLine } from './billingSimulation';
import { INITIAL_PAYMENT_WAIVE_CODE } from './initialPaymentWaiver';

export type DraftBillingEventDate = BillingEventDate & {
  /** `initial_payment` marks the date the Draft's commit is paid on. */
  kind: 'initial_payment' | 'scheduled';
};

export type DraftBillingEventSimulationResult = Omit<BillingEventSimulationResult, 'dates'> & {
  dates: DraftBillingEventDate[];
};

export interface PendingOneOff {
  product_id: number | null;
  name: string;
  /** The figure actually charged, VAT-inclusive. */
  amount: number;
  /** The price before a Promotion or direct discount, when it was recorded. */
  list_price: number | null;
}

export interface DraftSimulationInput {
  base: BillingEventSimulationResult;
  /** What committing the Draft asks for, dated `date` (null when it owes nothing). */
  initial: {
    date: string; lines: BillingEventLine[];
    /**
     * #3167: the dates whose scheduled lines the initial payment already carries (a Product's first
     * stretch from today beside a plan starting later). Their groups are replaced by it, so no
     * charge is listed twice.
     */
    coveredDates?: string[];
    /**
     * #4696: the future charges the initial payment settles early (`InitialCharge.futureSettled`). Each
     * keeps its line on its own date, owing what is left of it; the money is counted once, in `lines`.
     */
    futureSettled?: Array<{ date: string; kind: string; product_id: number | null; label: string; amount: number; as: 'prepaid' | 'waived' }>;
  } | null;
  oneOffs: PendingOneOff[];
  /** `YYYY-MM-DD` — the date one-offs are paid on. */
  today: string;
}

const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const totalOf = (lines: BillingEventLine[]) => cents(lines.reduce((s, l) => s + Number(l.actual_charge), 0));

/** The engine's line, restated in the simulation's wire shape (as `groupBillingEventsByDate()` does). */
export function toBillingEventLine(line: SimulationLine): BillingEventLine {
  return {
    kind: line.kind, label: line.label, product_id: line.product_id, mandatory: false,
    quantity: line.quantity, unit_price: line.unit_price, regular_price: line.regular_price,
    actual_charge: line.actual_charge, prepaid_periods: line.prepaid_periods, prepaid_cadence: line.prepaid_cadence ?? null, proration: line.proration ?? null, fee_split: line.fee_split ?? null, prepaid_breakdown: line.prepaid_breakdown ?? null, benefits: line.benefits,
  };
}

export function oneOffLine(o: PendingOneOff): BillingEventLine {
  const regular = o.list_price != null && o.list_price >= o.amount ? o.list_price : o.amount;
  return {
    kind: 'product', label: o.name, product_id: o.product_id, mandatory: false, quantity: 1,
    unit_price: regular, regular_price: regular, actual_charge: cents(o.amount),
    prepaid_periods: null, prepaid_cadence: null, benefits: [],
  };
}

export function composeDraftSimulation(input: DraftSimulationInput): DraftBillingEventSimulationResult {
  const groups = new Map<string, DraftBillingEventDate>();
  for (const d of input.base.dates) groups.set(d.date, { ...d, lines: [...d.lines], kind: 'scheduled' });

  if (input.initial && input.initial.lines.length > 0) {
    const existing = groups.get(input.initial.date);
    for (const covered of input.initial.coveredDates ?? []) groups.delete(covered);
    for (const s of input.initial.futureSettled ?? []) {
      const group = groups.get(s.date);
      const i = group?.lines.findIndex((l) => !l.prepaid_covered && l.kind === s.kind && l.product_id === s.product_id
        && l.label === s.label && Number(l.actual_charge) > 0) ?? -1;
      if (!group || i < 0) continue;
      const line = group.lines[i];
      const actual_charge = Math.max(0, cents(Number(line.actual_charge) - s.amount));
      group.lines[i] = s.as === 'prepaid'
        ? { ...line, actual_charge, prepaid_covered: true }
        : { ...line, actual_charge, benefits: [...line.benefits, {
          source: 'personal', name: null, action: 'waive', value: null, code: INITIAL_PAYMENT_WAIVE_CODE, period_status: null,
        }] };
      group.total = totalOf(group.lines);
    }
    groups.set(input.initial.date, {
      date: input.initial.date,
      lines: [...input.initial.lines],
      total: totalOf(input.initial.lines),
      cycle: existing?.cycle ?? null,
      kind: 'initial_payment',
    });
  }

  if (input.oneOffs.length > 0) {
    const group = groups.get(input.today)
      ?? { date: input.today, lines: [], total: 0, cycle: null, kind: 'scheduled' as const };
    group.lines = [...group.lines, ...input.oneOffs.map(oneOffLine)];
    group.total = totalOf(group.lines);
    groups.set(input.today, group);
  }

  const dates = [...groups.values()].sort((a, b) => a.date.localeCompare(b.date));
  const available = input.base.available || dates.length > 0;
  return {
    ...input.base,
    available,
    reason: available ? null : input.base.reason,
    anchor_date: input.base.anchor_date ?? dates[0]?.date ?? null,
    horizon_date: input.base.horizon_date ?? dates[dates.length - 1]?.date ?? null,
    dates,
    total: cents(dates.reduce((s, d) => s + d.total, 0)),
  };
}
