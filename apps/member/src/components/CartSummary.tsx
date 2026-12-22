'use client';

// #2973 stage 2 — the collapsible Summary of a cart, drawn once for My Products
// and the Home cart card. Presentation only: the review (contracted items,
// cancelled items, the initial payment and its total) is the server's and was
// read with the version, so opening the card fetches nothing.
import type { CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { MemberCollapsibleCard } from '@/components/MemberCollapsibleCard';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateOnly } from '@/lib/gymFormat';
import { memberTheme } from '@/lib/memberChrome';
import {
  reviewFrequencyKey,
  reviewBeneficiary,
  reviewLineAllReasons,
  reviewLineStruckPrice,
  summaryReasonText,
  reviewLineSessionAllowance,
  reviewSections,
  reviewContractedGroups,
  reviewPendingDeletions,
  type MemberSetReview,
} from '@/lib/memberProducts';
import { formatPaymentAmount, prepaidPaymentKey } from '@/lib/memberPayments';

export function CartSummary({ review, defaultOpen = false }: { review: MemberSetReview; defaultOpen?: boolean }) {
  const t = useTranslations();
  const gymFmt = useGymFormatSettings();
  const { cancelled } = reviewSections(review);
  // #2973 stage 8 — plans with their included Products nested beneath, then the standalone Products.
  const groups = reviewContractedGroups(review);
  const pendingDeletions = reviewPendingDeletions(review);
  const currency = review.currency ?? 'EUR';
  const money = (n: number | null | undefined) => (n == null ? '—' : formatPaymentAmount(n, currency, gymFmt) ?? '—');
  const itemRow = (i: typeof cancelled[number], k: string) => {
    const freqKey = reviewFrequencyKey(i.billing_frequency);
    const price = i.final_price ?? i.regular_price;
    const beneficiary = reviewBeneficiary(review, i);
    return (
      <li key={k} style={S.item}>
        <span style={i.state === 'cancelling' ? { ...S.text, textDecoration: 'line-through' } : S.text}>{i.name}</span>
        {beneficiary && <span style={S.meta}>· {'family' in beneficiary ? t('membership.summary_beneficiary_family') : beneficiary.name}</span>}
        {i.quantity != null && i.quantity > 1 && <span style={S.meta}>× {i.quantity}</span>}
        {price != null && <span style={S.meta}>· {money(price)}{freqKey ? ` / ${t(freqKey as any)}` : ''}</span>}
        {i.promotions.filter(Boolean).length > 0 && <span style={S.meta}>· {i.promotions.filter(Boolean).join(', ')}</span>}
      </li>
    );
  };
  return (
    <MemberCollapsibleCard
      title={t('membership.summary_heading')}
      summary={t('membership.summary_total_short', { amount: money(review.amount_due) })}
      defaultOpen={defaultOpen}
      bodyStyle={S.body}
    >
      {groups.plans.length === 0 && groups.products.length === 0 && (<>
        <p style={S.label}>{t('membership.summary_contracted')}</p>
        <p style={S.hint}>{t('membership.summary_none')}</p>
      </>)}
      {groups.plans.length > 0 && (<>
        <p style={S.label}>{t('membership.summary_plans')}</p>
        <ul style={S.list} data-summary-plans>
          {groups.plans.map((g, n) => (
            <li key={`p-${n}`} style={S.group}>
              <ul style={S.list}>{itemRow(g.plan, `p-${n}-plan`)}</ul>
              {g.included.length > 0 && (
                <ul style={S.nested} data-summary-included>
                  {g.included.map((b, m) => {
                    const freqKey = reviewFrequencyKey(b.billing_frequency);
                    return (
                      <li key={`p-${n}-i-${m}`} style={S.item}>
                        <span style={S.text}>{b.name}</span>
                        <span style={S.meta}>· {'family' in b.beneficiary ? t('membership.summary_beneficiary_family') : b.beneficiary.name}</span>
                        {b.quantity > 1 && <span style={S.meta}>× {b.quantity}</span>}
                        {freqKey && <span style={S.meta}>· {t(freqKey as any)}</span>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </>)}
      {groups.products.length > 0 && (<>
        <p style={S.label}>{t('membership.summary_products')}</p>
        <ul style={S.list} data-summary-products>
          {groups.products.map((i, n) => {
            const freqKey = reviewFrequencyKey(i.billing_frequency);
            return (
              <li key={`s-${n}`} style={S.item}>
                <span style={S.text}>{i.name}</span>
                {i.beneficiary && <span style={S.meta}>· {'family' in i.beneficiary ? t('membership.summary_beneficiary_family') : i.beneficiary.name}</span>}
                {i.quantity != null && i.quantity > 1 && <span style={S.meta}>× {i.quantity}</span>}
                {i.price != null && <span style={S.meta}>· {money(i.price)}{freqKey ? ` / ${t(freqKey as any)}` : ''}</span>}
                {i.promotions.length > 0 && <span style={S.meta}>· {i.promotions.join(', ')}</span>}
              </li>
            );
          })}
        </ul>
      </>)}
      {cancelled.length > 0 && (<>
        <p style={S.label}>{t('membership.summary_cancelled')}</p>
        <ul style={S.list}>{cancelled.map((i, n) => itemRow(i, `x-${n}`))}</ul>
      </>)}
      {pendingDeletions.length > 0 && (<>
        <p style={S.label}>{t('membership.summary_deleted')}</p>
        <ul style={S.list}>
          {pendingDeletions.map((d, n) => (
            <li key={`d-${n}`} data-pending-deletion style={{ ...S.item, color: memberTheme.statusError }}>
              <span style={{ ...S.text, color: memberTheme.statusError }}>{d.name}</span>
              <span style={{ ...S.meta, color: memberTheme.statusError, border: `1px solid ${memberTheme.statusError}`, borderRadius: 10, padding: '0 6px', fontWeight: 600 }}>{t('membership.summary_deleted_chip')}</span>
              {d.ends_on && <span style={{ ...S.meta, color: memberTheme.statusError }}>· {t('membership.summary_ends_on', { date: formatGymDateOnly(d.ends_on, gymFmt) })}</span>}
            </li>
          ))}
        </ul>
      </>)}
      <p style={S.label}>{t('membership.summary_initial_payment')}</p>
      {review.immediate_lines.length === 0
        ? <p style={S.hint}>{t('membership.summary_nothing_due')}</p>
        : (<>
          {/* #3434 — one structured line per item: Product and Amount (incl. VAT) aligned, then its
              Quantity, the pricing facts and each Benefit / Discount on a row of its own. */}
          <div style={S.head} aria-hidden="true">
            <span>{t('membership.summary_col_product')}</span>
            <span>{t('membership.summary_col_amount')}</span>
          </div>
          <ul style={S.list} data-summary-initial-lines>
            {review.immediate_lines.map((l, n) => {
              const struck = reviewLineStruckPrice(l);
              const prepaidKey = prepaidPaymentKey(l.prepaid_periods, l.prepaid_cadence);
              // #4371 — every treatment that applies, the proration among them, one per row.
              const reasons = reviewLineAllReasons(l);
              const allowance = reviewLineSessionAllowance(l);
              const facts = [
                // #4436 — no separate regular-price fact: the struck-through amount beside the amount due says it once.
                // #2883 — a Membership Fee collecting a Pre-paid Duration says how many periods it covers.
                prepaidKey ? t(`payments.${prepaidKey}` as any, { count: l.prepaid_periods as number }) : null,
              ].filter(Boolean) as string[];
              const totals = [
                l.tax_rate_percent != null ? t('membership.summary_line_tax', { rate: l.tax_rate_percent }) : null,
              ].filter(Boolean) as string[];
              return (
                <li key={`l-${n}`} style={S.line} data-summary-line>
                  <div style={S.row}>
                    <span style={{ ...S.text, fontWeight: 600 }}>{l.item_name ?? '—'}</span>
                    <span style={S.amount} data-summary-line-amount>
                      {/* #4371 — the regular price struck through beside the amount due, when they differ. */}
                      {struck != null && <><s data-summary-line-regular style={S.struck}>{money(struck)}</s>{' → '}</>}
                      {money(l.amount)}
                    </span>
                  </div>
                  <div style={S.sub}>{t('membership.summary_line_quantity', { quantity: l.quantity })}</div>
                  {l.future_date && l.future_amount != null && (l.deferred || l.prepaid) && (
                    // #4696 — the item starts later: charged on that date, or already in this payment.
                    <div style={S.sub} data-summary-future-start>
                      {t(l.prepaid ? 'membership.summary_future_prepaid' : 'membership.summary_future_scheduled',
                        { date: formatGymDateOnly(l.future_date, gymFmt), amount: money(l.future_amount) ?? '' })}
                    </div>
                  )}
                  {allowance && (
                    // #3645 — how a renewing Session Benefit's quantity was reached in this cycle.
                    <div style={S.sub} data-summary-session-allowance>
                      {t('membership.summary_line_allowance', {
                        quantity: allowance.quantity, perRenewal: allowance.perRenewal,
                        frequency: t(allowance.frequencyKey as any), period: t(allowance.periodKey as any),
                      })}
                    </div>
                  )}
                  {facts.length > 0 && <div style={S.sub}>{facts.join(' · ')}</div>}
                  {reasons.map((r, m) => (
                    <div key={`l-${n}-r-${m}`} style={S.reason} data-summary-reason>
                      <span style={{ fontWeight: 600 }}>{t(r.typeKey as any)}:</span>{' '}
                      <span>{summaryReasonText(r, (k, v) => t(k as any, v as any), (n) => money(n) ?? '')}</span>
                      {r.percent != null && <span>{' · '}{t('membership.summary_reason_off', { percent: r.percent })}</span>}
                    </div>
                  ))}
                  {totals.length > 0 && <div style={S.sub}>{totals.join(' · ')}</div>}
                </li>
              );
            })}
          </ul>
        </>)}
      <div style={S.total}>
        <span style={{ ...S.text, fontWeight: 700 }}>{t('membership.summary_total')}</span>
        <span style={{ ...S.amount, fontWeight: 700 }}>{money(review.amount_due)}</span>
      </div>
    </MemberCollapsibleCard>
  );
}

const S: Record<string, CSSProperties> = {
  body: { padding: '0 16px 14px', fontSize: 13 },
  label: { margin: '10px 0 4px', fontSize: 11.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.4, color: memberTheme.textMuted },
  hint: { margin: 0, fontSize: 13, color: memberTheme.textMuted },
  list: { listStyle: 'none', padding: 0, margin: 0 },
  item: { padding: '5px 0', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'baseline' },
  line: { padding: '7px 0', borderBottom: `1px solid ${memberTheme.separator}` },
  head: { display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11, color: memberTheme.textMuted, paddingBottom: 2, borderBottom: `1px solid ${memberTheme.separator}` },
  reason: { fontSize: 12, color: memberTheme.text, marginTop: 2 },
  group: { padding: '2px 0' },
  nested: { listStyle: 'none', margin: '0 0 4px', padding: '0 0 0 12px', borderLeft: `2px solid ${memberTheme.separator}` },
  text: { fontSize: 13, color: memberTheme.text },
  meta: { fontSize: 11.5, color: memberTheme.textMuted },
  amount: { fontSize: 13, fontVariantNumeric: 'tabular-nums', color: memberTheme.text, whiteSpace: 'nowrap', flexShrink: 0 },
  sub: { fontSize: 11.5, color: memberTheme.textMuted, marginTop: 2 },
  total: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingTop: 8 },
  struck: { color: memberTheme.textMuted, fontWeight: 400 },
  row: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
};
