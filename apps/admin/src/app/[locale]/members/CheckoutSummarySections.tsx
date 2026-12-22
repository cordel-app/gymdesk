'use client';

// #2860 — the Product Set Summary shown before Save & Pay, as two sections:
//
//   - Initial Payment: the commit charge line by line (#3381 stage 2: Product,
//     its Source — Plan / Product / `—`, the line's own, #3270 —, quantity, the base price before discounts with its formula, the benefits,
//     discounts and proration, VAT rate, VAT amount and the amount — the last two
//     0 when waived) with the subtotal, the discounts, the tax
//     breakdown by rate and the total. Every figure is the server's
//     (`initial_payment` on `GET /product-sets/:id/review`, which restates
//     `commitCharge()`): nothing here adds anything up.
//   - Contracted Products & Plans: names, the billing period and the members
//     only. The shape it draws carries no amount.
//
// Both are presentation of one read, which the Summary re-asks whenever the
// Draft changes (`useDraftReview()`'s reload key), so they cannot drift apart.

import React, { type CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { alertTextColor, cardHintStyle, cardSubLabelStyle } from '@/components/formChrome';
import { primaryActionColors } from '@/components/ui';
import { listHeaderCellStyle, listCellStyle, LIST_DIVIDER_COLOR } from '@/components/listChrome';
import { formatGymAmount, formatGymDateOnly } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { billingFrequencyLabel, cadenceFrequencyLabel, prepaidPaymentLabel } from '@/lib/billingFrequency';
import { prepaidBreakdownLabel } from '@/lib/prepaidBreakdown';
import { lineSourceLabelKey } from '@/lib/billingEventLineSource';
import type { ContractedItemLike, ImmediateCancellationLike, InitialPaymentLike } from './productsWorkflowView';
import { LineReasonText } from './LineReasonText';
import { futureStartNoteKey, initialPaymentPrepayAction, basePriceFormula, compactInitialPaymentLabel, initialPaymentLineName, contractedMembersText, discountEntries, initialPaymentLineAction, lineReducedToZero, sessionAllowanceNote, splitContracted, waiveNeedsConfirmation } from './productsWorkflowView';
import { secondaryBtnSmall } from '@/components/formChrome';
import { ConfirmDialog } from '@/components/ConfirmDialog';

const money = (n: number) => `${n.toFixed(2)} €`;

/**
 * `compact` (#3285) is the Save & Pay confirmation's view of the same read: one row per line with
 * the item (its quantity appended when above one) and the line's final VAT-inclusive `amount`,
 * zero lines included, in the server's order; the totals below are the full view's, unchanged.
 * The Products tab's Summary keeps the full breakdown.
 */
/**
 * #3284 stage 2 — the staff per-line Waive / Revert waive. Passed only where an In Cart Initial
 * Payment is editable (the Products tab's Summary); a read-only view passes none and renders no
 * action column. The server re-prices and re-judges every request; this only asks. #4696: and the
 * Pre-pay / Undo pre-pay of a line that starts in the future, beside it.
 */
export interface InitialPaymentWaiveControl {
  onAction: (kind: 'waive' | 'revert' | 'prepay' | 'revert-prepay', lineKey: string) => void;
  /** The line a request is in flight for; every action is disabled meanwhile. */
  busyKey: string | null;
}

export function InitialPaymentSection({ payment, compact = false, waive = null }: {
  payment: InitialPaymentLike | null | undefined; compact?: boolean; waive?: InitialPaymentWaiveControl | null;
}) {
  const t = useTranslations('members');
  const tFreq = useTranslations('billing_frequency');
  // #3270 (reopened) — the Source column reads the Billing Event lines' own labels, one wording.
  const tLine = useTranslations('billing_events_page');
  const fmt = useGymFormatSettings();
  const [confirming, setConfirming] = React.useState<{ lineKey: string; name: string; amount: number } | null>(null);
  if (!payment) return null;
  // #3763 — a Membership Fee line names itself and its plan.
  const feeLabel = (plan: string) => t('checkout_membership_fee_line', { plan });
  if (payment.total == null) return <p style={cardHintStyle}>{t('review_error_amount')}</p>;
  if (payment.lines.length === 0) return <p style={cardHintStyle}>{t('review_nothing_due')}</p>;
  const totalsBlock = (
    <div style={totals}>
      {payment.discount_total > 0 && <>
        <TotalRow label={t('checkout_total_before_discounts')} value={money(payment.total_before_discounts)} />
        <TotalRow label={t('checkout_total_discounts')} value={`−${money(payment.discount_total)}`} />
      </>}
      <TotalRow label={t('checkout_subtotal_excl_vat')} value={money(payment.subtotal_excl_tax)} />
      <TotalRow label={t('checkout_total_vat')} value={money(payment.tax_total)} />
      <TotalRow strong label={t('checkout_total_initial_payment')} value={money(payment.total)} />
    </div>
  );
  if (compact) {
    return (
      <div data-initial-payment data-initial-payment-compact>
        <table style={compactTable}>
          <thead>
            <tr>
              <th style={th}>{t('checkout_col_item')}</th>
              <th style={thNum}>{t('checkout_col_amount')}</th>
            </tr>
          </thead>
          <tbody>
            {payment.lines.map((l, i) => (
              <tr key={i} data-initial-payment-line>
                <td style={compactItem}>{compactInitialPaymentLabel(l, feeLabel)}</td>
                <td style={tdNum}>{money(l.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {totalsBlock}
      </div>
    );
  }
  return (
    <div data-initial-payment style={{ overflowX: 'auto' }}>
      <table style={table}>
        <thead>
          <tr>
            <th style={th}>{t('checkout_col_product')}</th>
            <th style={th}>{tLine('col_line_source')}</th>
            <th style={thNum}>{t('checkout_col_quantity')}</th>
            <th style={thNum}>{t('checkout_col_base_price')}</th>
            <th style={th}>{t('checkout_col_discount')}</th>
            <th style={thNum}>{t('checkout_col_tax_rate')}</th>
            <th style={thNum}>{t('checkout_col_tax')}</th>
            <th style={thNum}>{t('checkout_col_amount')}</th>
            {waive && <th style={thNum} data-initial-payment-actions>{t('col_actions')}</th>}
          </tr>
        </thead>
        <tbody>
          {payment.lines.map((l, i) => {
            const action = waive ? initialPaymentLineAction(l) : null;
            const prepay = waive ? initialPaymentPrepayAction(l) : null;
            const futureNote = futureStartNoteKey(l);
            const waivedAmount = l.effective_date ? l.scheduled_amount ?? l.amount : l.amount;
            const entries = discountEntries(l);
            // #2883 — a Membership Fee charge that collects a Pre-paid Duration says how many billing
            // periods its amount covers, in the plan's cadence; the quantity stays the number of fees.
            const prepaid = prepaidPaymentLabel(l.prepaid_periods, l.prepaid_cadence, tFreq as any);
            const allowance = sessionAllowanceNote(l);
            const breakdown = prepaidBreakdownLabel(l.prepaid_breakdown, tFreq as never, money);
            return (
              <tr key={i} data-initial-payment-line>
                <td style={td}>
                  {initialPaymentLineName(l, feeLabel)}
                  {l.fee_split && (
                    // #2970 — the prorated stretch and the full prepaid periods are separate parts of
                    // this charge, each with its own dates and amount (VAT included).
                    <span data-fee-split style={{ ...cardHintStyle, margin: 0, display: 'block' }}>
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
                    <span data-future-start={futureNote} style={{ ...cardHintStyle, margin: 0, display: 'block' }}>
                      {t(futureNote, { date: formatGymDateOnly(l.effective_date!, fmt), amount: money(l.scheduled_amount!) })}
                    </span>
                  )}
                  {prepaid && <span data-prepaid-periods style={{ ...cardHintStyle, margin: 0, display: 'block' }}>{prepaid}</span>}
                  {breakdown && (
                    // #3960 stage 2 — which periods the prepayment collects and how each was priced.
                    <span data-prepaid-breakdown style={{ ...cardHintStyle, margin: 0, display: 'block' }}>{breakdown}</span>
                  )}
                  {allowance && (
                    // #3645 — how a renewing Session Benefit's quantity was reached in this cycle.
                    <span data-session-allowance style={{ ...cardHintStyle, margin: 0, display: 'block' }}>
                      {t('checkout_line_allowance', {
                        quantity: allowance.quantity, perRenewal: allowance.perRenewal,
                        frequency: t(allowance.frequencyKey as any), period: t(allowance.periodKey as any),
                      })}
                    </span>
                  )}
                </td>
                <td style={td} data-line-source={l.source ?? ''}>
                  {/* #3270 (reopened) — the line's own persisted source (#3254), never inferred; `—` where none applies. */}
                  {(() => { const key = lineSourceLabelKey(l.source); return key ? tLine(key) : '—'; })()}
                </td>
                <td style={tdNum}>{l.quantity}</td>
                <td style={tdNum} data-line-base-price>
                  {money(l.base_price ?? l.line_total)}
                  {l.base_price_breakdown && (
                    // #3381 stage 2 — how the Base Price is made up: Qty × the Product's base price ×
                    // the proration. The server's factors, shown only; nothing is computed here.
                    <span data-base-price-breakdown style={{ ...cardHintStyle, margin: 0, display: 'block' }}>
                      {basePriceFormula(l.base_price_breakdown, money)}
                    </span>
                  )}
                </td>
                <td style={td} data-line-treatments>
                  {/* #3282 stage 3 — explanatory text only; the column states no amount of its own. */}
                  {entries.length === 0 && !l.proration ? '—' : null}
                  {/* #3284 — every treatment: a bold label (Benefit / Promotion / Manual adjustment / Initial payment) and its detail. */}
                  {entries.map((e, k) => (
                    <span key={k} data-line-reason={e.typeKey ?? ''} style={{ ...cardHintStyle, margin: 0, display: 'block' }}>
                      <LineReasonText entry={e} translate={(k, v) => t(k as any, v as any)} formatAmount={(n) => formatGymAmount(n, fmt)} />
                    </span>
                  ))}
                  {l.proration && (
                    // #3381 stage 2 — the proration the first charge applied, by the Product's own
                    // calendar, as its own line beside the treatments: **Proration**: 6 of 30 days.
                    <span data-line-proration style={{ ...cardHintStyle, margin: 0, display: 'block' }}>
                      <strong>{t('checkout_line_proration_label')}</strong>
                      {`: ${t('checkout_line_proration_detail', { days: l.proration.days, period: l.proration.period_days })}`}
                    </span>
                  )}
                </td>
                <td style={tdNum}>{l.tax_rate_percent != null ? `${l.tax_rate_percent}%` : '—'}</td>
                <td style={tdNum}>{money(l.tax_amount)}</td>
                <td style={tdNum}>
                  {money(l.amount)}
                  {lineReducedToZero(l) && <div style={{ ...cardHintStyle, margin: 0 }} data-line-free>{t('checkout_line_no_charge')}</div>}
                </td>
                {waive && (
                  <td style={tdNum}>
                    {prepay && (
                      <button
                        type="button"
                        data-line-action={prepay.kind}
                        style={{ ...secondaryBtnSmall, marginRight: action ? 6 : 0 }}
                        disabled={waive.busyKey != null}
                        onClick={() => waive.onAction(prepay.kind, prepay.lineKey)}
                      >
                        {t(prepay.kind === 'prepay' ? 'checkout_action_prepay' : 'checkout_action_revert_prepay')}
                      </button>
                    )}
                    {action && (
                      <button
                        type="button"
                        data-line-action={action.kind}
                        style={secondaryBtnSmall}
                        disabled={waive.busyKey != null}
                        onClick={() => (waiveNeedsConfirmation(action.kind, waivedAmount)
                          ? setConfirming({ lineKey: action.lineKey, name: initialPaymentLineName(l, feeLabel), amount: waivedAmount })
                          : waive.onAction(action.kind, action.lineKey))}
                      >
                        {t(action.kind === 'waive' ? 'checkout_action_waive' : 'checkout_action_revert_waive')}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {totalsBlock}
      {waive && (
        // #3440 stage 2 — a Waive over 50 € is confirmed first; Cancel leaves the line as it was.
        <ConfirmDialog
          open={confirming != null}
          title={t('checkout_waive_confirm_title')}
          message={confirming ? t('checkout_waive_confirm_message', { item: confirming.name, amount: money(confirming.amount) }) : ''}
          confirmLabel={t('checkout_waive_confirm')}
          cancelLabel={t('checkout_waive_cancel')}
          busy={waive.busyKey != null}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const target = confirming;
            setConfirming(null);
            if (target) waive.onAction('waive', target.lineKey);
          }}
        />
      )}
    </div>
  );
}

/**
 * #3188 — the Summary of a cart being reviewed: one panel on the Theme's app background, the
 * Total Initial Payment large at its upper right, the full breakdown and the contracted items
 * below. The headline is `payment.total`, the very figure the breakdown's last row prints, so the
 * two cannot disagree; it re-renders with the read whenever the cart changes. The header wraps,
 * so on a narrow screen the amount drops under the title rather than covering the breakdown.
 */
export function CheckoutSummaryPanel({ payment, contracted, immediateCancellations = null, waive = null }: {
  payment: InitialPaymentLike | null | undefined;
  contracted: ContractedItemLike[] | null | undefined;
  /** #3439 — the plans this commit cancels today; a section of its own, absent when there are none. */
  immediateCancellations?: ImmediateCancellationLike[] | null;
  /** #3284 stage 2 — the per-line Waive / Revert waive, only where the In Cart payment is editable. */
  waive?: InitialPaymentWaiveControl | null;
}) {
  const t = useTranslations('members');
  const total = payment?.total ?? null;
  return (
    <div data-checkout-summary style={panel}>
      <div style={panelHeader}>
        <div style={sectionHeading} data-summary-heading>{t('checkout_initial_payment')}</div>
        {total != null && (
          <div data-initial-payment-headline style={headline}>
            <div style={headlineLabel}>{t('checkout_total_initial_payment')}</div>
            <div style={headlineAmount}>{money(total)}</div>
          </div>
        )}
      </div>
      <InitialPaymentSection payment={payment} waive={waive} />
      <div style={{ ...sectionHeading, marginTop: 20 }} data-summary-heading>{t('checkout_contracted')}</div>
      <ContractedItemsSection items={contracted} />
      {immediateCancellations && immediateCancellations.length > 0 && (
        <>
          <div style={{ ...sectionHeading, marginTop: 20 }} data-summary-heading>{t('checkout_immediate_cancellation')}</div>
          <ImmediateCancellationsSection items={immediateCancellations} />
        </>
      )}
    </div>
  );
}

/**
 * #3439 — the plans this commit cancels today, each with the Products it includes nested beneath it,
 * so a plan's Products never read as standalone cancellations. Distinct from a Cancel at End Date
 * plan (struck through under Contracted Products & Plans with *To be canceled*): its own heading and
 * an *Immediate cancellation* chip in the Theme's alert colour. Presentation of the review only.
 */
export function ImmediateCancellationsSection({ items }: { items: ImmediateCancellationLike[] }) {
  const t = useTranslations('members');
  const tFreq = useTranslations('billing_frequency');
  const gymFmt = useGymFormatSettings();
  return (
    <ul data-immediate-cancellations style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 14 }}>
      {items.map((p, n) => (
        <li key={n} data-immediate-cancellation style={{ color: alertTextColor }}>
          <strong style={{ textDecoration: 'line-through' }}>{p.name}</strong>
          {' '}<span data-immediate-cancellation-chip style={{ border: `1px solid ${alertTextColor}`, borderRadius: 10, padding: '0 6px', fontSize: 11, fontWeight: 600 }}>{t('checkout_immediate_cancellation')}</span>
          {p.ends_on ? ` · ${t('checkout_ends_on', { date: formatGymDateOnly(p.ends_on, gymFmt) })}` : ''}
          {p.members.length > 0 ? ` · ${contractedMembersText(p.members)}` : ''}
          {p.included.length > 0 && (
            <ul style={{ margin: '2px 0 0', paddingLeft: 18, fontSize: 13 }} data-immediate-cancellation-products>
              {p.included.map((b, k) => (
                <li key={k}>
                  {b.name}{b.quantity > 1 ? ` × ${b.quantity}` : ''}
                  {` · ${billingFrequencyLabel(b.billing_frequency, tFreq) ?? '—'}`}
                  {b.members.length > 0 ? ` · ${contractedMembersText(b.members)}` : ''}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function TotalRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, fontWeight: strong ? 700 : 400 }} data-total-row>
      <span>{label}</span><span>{value}</span>
    </div>
  );
}

export function ContractedItemsSection({ items }: { items: ContractedItemLike[] | null | undefined }) {
  const t = useTranslations('members');
  const tFreq = useTranslations('billing_frequency');
  const gymFmt = useGymFormatSettings();
  if (!items) return null;
  if (items.length === 0) return <p style={cardHintStyle}>{t('checkout_contracted_none')}</p>;
  const { recurring, oneOff } = splitContracted(items);
  const period = (i: ContractedItemLike | { billing_frequency: string | null; cadence?: null }) =>
    'cadence' in i && i.cadence
      ? cadenceFrequencyLabel(i.cadence.interval, i.cadence.unit, tFreq)
      : billingFrequencyLabel(i.billing_frequency, tFreq) ?? '—';
  const members = (list: ContractedItemLike['members']) => contractedMembersText(list) ?? t('checkout_members_family');
  const group = (label: string, list: ContractedItemLike[], attr: string) => list.length > 0 && (
    <div {...{ [attr]: true }} style={{ marginBottom: 8 }}>
      <div style={cardSubLabelStyle}>{label}</div>
      <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 14 }}>
        {list.map((i, n) => (
          <li key={n} data-contracted-kind={i.kind} {...(i.pending_deletion ? { 'data-pending-deletion': true } : {})} {...(i.pending_reactivation ? { 'data-pending-reactivation': true } : {})}
            style={i.pending_deletion ? { color: alertTextColor } : undefined}>
            {/* #3302: an item the Draft ends is struck through; a plan says it is being canceled. */}
            <strong style={i.pending_deletion ? { textDecoration: 'line-through' } : undefined}>{i.name}</strong>
            {i.pending_deletion && (
              <>
                {' '}<span data-deleted-chip style={{ border: `1px solid ${alertTextColor}`, borderRadius: 10, padding: '0 6px', fontSize: 11, fontWeight: 600 }}>{t(i.kind === 'plan' ? 'checkout_to_be_canceled' : 'checkout_deleted')}</span>
                {i.pending_deletion.ends_on ? ` · ${t('checkout_ends_on', { date: formatGymDateOnly(i.pending_deletion.ends_on, gymFmt) })}` : ''}
              </>
            )}
            {i.pending_reactivation && (
              <>
                {' '}<span data-reactivated-chip style={{ border: '1px solid currentColor', borderRadius: 10, padding: '0 6px', fontSize: 11, fontWeight: 600 }}>{t('checkout_reactivated')}</span>
                {` · ${t('product_set_open_ended')}`}
              </>
            )}
            {i.quantity != null && i.quantity > 1 ? ` × ${i.quantity}` : ''}
            {' · '}{i.period === 'one_off' ? t('checkout_one_off') : period(i)}
            {' · '}{members(i.members)}
            {i.included.length > 0 && (
              <ul style={{ margin: '2px 0 0', paddingLeft: 18, fontSize: 13 }}>
                {i.included.map((b, k) => (
                  <li key={k}>
                    {b.name}{b.quantity > 1 ? ` × ${b.quantity}` : ''}
                    {` · ${billingFrequencyLabel(b.billing_frequency, tFreq) ?? '—'}`}
                    {b.members.length > 0 ? ` · ${contractedMembersText(b.members)}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <div data-contracted-items>
      {group(t('checkout_recurring'), recurring, 'data-contracted-recurring')}
      {group(t('checkout_one_off_products'), oneOff, 'data-contracted-one-off')}
    </div>
  );
}

const table: CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 13 };
const th: CSSProperties = { ...listHeaderCellStyle, textAlign: 'left', padding: '6px 8px', fontSize: 13 };
const thNum: CSSProperties = { ...th, textAlign: 'right' };
// #3285 — two columns that fit the modal: the item takes the width and wraps by words only, the
// amount never wraps; `fixed` would squeeze the amount, so the table sizes from its content.
const compactTable: CSSProperties = { ...table, tableLayout: 'auto' };
const td: CSSProperties = { ...listCellStyle, padding: '6px 8px', fontSize: 13, borderTop: `1px solid ${LIST_DIVIDER_COLOR}` };
const tdNum: CSSProperties = { ...td, textAlign: 'right', whiteSpace: 'nowrap' };
const compactItem: CSSProperties = { ...td, width: '100%', overflowWrap: 'anywhere' };
const totals: CSSProperties = { marginTop: 8, marginLeft: 'auto', maxWidth: 360, fontSize: 13, display: 'grid', gap: 2 };
// #3188 (reopened) — the Member's expanded row is itself drawn on the Theme's app background
// (`listExpandedStyle`), so a panel painted with that same token was invisible. The panel takes
// the card surface tinted with the Theme's primary action colour, with a left rail in that colour,
// so it stands out on any theme without a colour of its own.
const SUMMARY_ACCENT = String(primaryActionColors.background);
const SUMMARY_SURFACE = 'var(--gd-card-bg, #ffffff)';
const panel: CSSProperties = {
  background: `color-mix(in srgb, ${SUMMARY_ACCENT} 7%, ${SUMMARY_SURFACE})`,
  border: `1px solid color-mix(in srgb, ${SUMMARY_ACCENT} 30%, ${SUMMARY_SURFACE})`,
  borderLeft: `4px solid ${SUMMARY_ACCENT}`, borderRadius: 8,
  padding: '14px 16px', marginTop: 8, marginBottom: 12,
};
const panelHeader: CSSProperties = {
  display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: '4px 16px', marginBottom: 8,
};
const headline: CSSProperties = { marginLeft: 'auto', textAlign: 'right' };
// #3270 — the two section headings of the Summary (Initial Payment, Contracted Products & Plans):
// the Theme's own text colour at a heading's size and weight, so they read as the sections' titles
// and stay apart from the muted sub-labels and line details below them.
const sectionHeading: CSSProperties = {
  fontSize: 16, fontWeight: 700, lineHeight: 1.3, color: 'var(--gd-text, #111827)', margin: '0 0 6px',
};
const headlineLabel: CSSProperties = { ...cardSubLabelStyle, margin: 0 };
const headlineAmount: CSSProperties = { fontSize: 32, fontWeight: 800, lineHeight: 1.1, whiteSpace: 'nowrap', color: 'var(--gd-text, #111827)' };
