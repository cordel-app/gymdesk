'use client';

// #4853 — the notes beneath an Initial Payment line, drawn once for the two views that show them: the
// Summary (from the review's line) and the Billing Event Lines (from the same facts, stored on the
// line at Save & Pay). Every figure is the server's; this only words them.

import React, { type CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { formatGymDateOnly } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { prepaidPaymentLabel } from '@/lib/billingFrequency';
import { prepaidBreakdownLabel } from '@/lib/prepaidBreakdown';
import { futureStartNoteKey, sessionAllowanceNote, type InitialPaymentLike } from './productsWorkflowView';

type SummaryLine = InitialPaymentLike['lines'][number];

/** A line's stored notes (`notes` on `GET /payments/billing-events/:id`), in the Summary line's own fields. */
export type LineNotesLike = Pick<SummaryLine,
  'fee_split' | 'effective_date' | 'scheduled_amount' | 'prepaid' | 'waived'
  | 'prepaid_periods' | 'prepaid_cadence' | 'prepaid_breakdown' | 'session_allowance' | 'proration'>;

const money = (n: number) => `${n.toFixed(2)} €`;

/** What the charge is made of, beneath the item's name. */
export function LineItemNotes({ line: l, style }: { line: LineNotesLike & Pick<SummaryLine, 'quantity'>; style: CSSProperties }) {
  const t = useTranslations('members');
  const tFreq = useTranslations('billing_frequency');
  const fmt = useGymFormatSettings();
  const futureNote = futureStartNoteKey(l);
  // #2883 — a Membership Fee charge that collects a Pre-paid Duration says how many billing
  // periods its amount covers, in the plan's cadence; the quantity stays the number of fees.
  const prepaid = prepaidPaymentLabel(l.prepaid_periods, l.prepaid_cadence, tFreq as any);
  const allowance = sessionAllowanceNote(l);
  const breakdown = prepaidBreakdownLabel(l.prepaid_breakdown, tFreq as never, money);
  return (
    <>
      {l.fee_split && (
        // #2970 — the prorated stretch and the full prepaid periods are separate parts of
        // this charge, each with its own dates and amount (VAT included).
        <span data-fee-split style={style}>
          {/* #3440 stage 2 — the review splits such a fee into two lines, each carrying one part. */}
          {l.fee_split.prorated && (
            <span data-fee-prorated style={{ display: 'block' }}>
              {t('checkout_split_prorated', {
                start: formatGymDateOnly(l.fee_split.prorated.start, fmt), end: formatGymDateOnly(l.fee_split.prorated.end, fmt),
                days: l.fee_split.prorated.days, period: l.fee_split.prorated.period_days, amount: money(l.fee_split.prorated.amount),
              })}
            </span>
          )}
          {l.fee_split.prepaid && (
            <span data-fee-prepaid style={{ display: 'block' }}>
              {t('checkout_split_prepaid', {
                periods: l.fee_split.prepaid.periods,
                start: formatGymDateOnly(l.fee_split.prepaid.start, fmt), end: formatGymDateOnly(l.fee_split.prepaid.end, fmt),
                amount: money(l.fee_split.prepaid.amount),
              })}
            </span>
          )}
        </span>
      )}
      {futureNote && (
        // #4696 — the line starts later: when it is charged, and how much then.
        <span data-future-start={futureNote} style={style}>
          {t(futureNote, { date: formatGymDateOnly(l.effective_date!, fmt), amount: money(l.scheduled_amount!) })}
        </span>
      )}
      {prepaid && <span data-prepaid-periods style={style}>{prepaid}</span>}
      {breakdown && (
        // #3960 stage 2 — which periods the prepayment collects and how each was priced.
        <span data-prepaid-breakdown style={style}>{breakdown}</span>
      )}
      {allowance && (
        // #3645 — how a renewing Session Benefit's quantity was reached in this cycle.
        <span data-session-allowance style={style}>
          {t('checkout_line_allowance', {
            quantity: allowance.quantity, perRenewal: allowance.perRenewal,
            frequency: t(allowance.frequencyKey as any), period: t(allowance.periodKey as any),
          })}
        </span>
      )}
    </>
  );
}

/** The proration the first charge applied, beside its treatments: **Proration**: 6 of 30 days. */
export function LineProrationNote({ proration, style }: { proration: LineNotesLike['proration']; style: CSSProperties }) {
  const t = useTranslations('members');
  if (!proration) return null;
  return (
    <span data-line-proration style={style}>
      <strong>{t('checkout_line_proration_label')}</strong>
      {`: ${t('checkout_line_proration_detail', { days: proration.days, period: proration.period_days })}`}
    </span>
  );
}
