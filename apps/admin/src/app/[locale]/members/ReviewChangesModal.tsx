'use client';

// #1537 — **Review your changes**: the differences between the Active
// configuration and the Draft, what is due today and what recurs after it, and
// the one global Save & Pay.
//
// It decides nothing a rule owns. The diff and the amount are
// `GET /product-sets/:id/review` (the amount from the very function Save & Pay
// charges from), and it is re-asked when the user confirms, so a stale figure
// can never be paid. Closing the modal discards nothing: the Draft stays.
//
// #3498 — drawn by the shared `PaymentModal` Pay now also uses: the Initial
// Payment amount large at the top right (`0 €` when nothing is due), the
// Initial Payment's lines listed first, then the method, the contracted /
// cancelled products and the forecast, which never feeds the amount.
//
// #3733 — the one payment-confirmation modal of every Admin checkout. A Draft Product Set is read
// from `GET /product-sets/:id/review` and paid through `POST /product-sets/:id/pay`; a standalone
// cart of one-time Products (no Draft carries it) is read from `GET /members/:id/product-purchases/
// cart-summary` — the same Initial Payment, methods and reasons — and paid through `POST …/checkout`
// with the method chosen. The only difference is the recurring forecast, drawn only while there is
// a recurring charge to show (`recurringForecastShown()`).

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiErrorMessage, useApiClient } from '@/lib/apiClient';
import { PaymentMethodSelect, PaymentModal } from '@/components/PaymentModal';
import { cardHintStyle, cardSectionLabelStyle, formErrorStyle } from '@/components/formChrome';
import type { BillingEventSimulationData } from '@/components/BillingEventSimulation';
import { ConfirmationErrorDetail } from '@/components/ConfirmationErrorDetail';
import { readConfirmationDiagnostic, type ConfirmationDiagnostic } from '@/lib/confirmationDiagnostic';
import { ProductSetForecast } from './MemberProductSet';
import { InitialPaymentSection } from './CheckoutSummarySections';
import type { InitialPaymentLike, SubmittedCart } from './productsWorkflowView';
import { cartCheckoutCommitted, chosenPaymentMethod, paymentActions, recurringForecastShown } from '@/lib/paymentConfirmation';
import { changeMessage, confirmAction, splitChanges, type ChangeLike, type ReviewLike } from './recurringProductsView';

interface Review extends ReviewLike {
  product_set_id?: number;
  status?: string;
  has_previous?: boolean;
  /** #3733: a standalone cart's Summary names the purchases its checkout pays. */
  purchase_ids?: number[];
  changes: ChangeLike[];
  /** #3007 — plans marked to be cancelled in this Draft; they end at Save & Pay and cost nothing. */
  plans_to_cancel?: Array<{ user_membership_id: number; plan_name: string | null }>;
  /** #3114: plans marked for reactivation; the commit reactivates them (no extra initial charge). */
  plans_to_reactivate?: Array<{ user_membership_id: number; plan_name: string | null }>;
  /** #3358: plans cancelled today instead of at their period end. */
  plans_to_cancel_immediately?: Array<{ user_membership_id: number; plan_name: string | null }>;
  /** #3358 stage 2 — the recurring Product lines cancelled today instead of at their End Date. */
  lines_to_cancel_immediately?: Array<{ line_id: number; product_name: string | null }>;
  /** #3358 stage 3 — Centers a member loses once the whole Draft commits (another plan's are excluded). */
  center_access_warnings?: Array<{ member_id: number; member_name: string | null; centers: Array<{ id: number; name: string }> }>;
  immediate_lines?: Array<{
    item_name: string | null; quantity: number; amount: number;
    regular_unit_price?: number | null; promotion_name?: string | null;
    tax_rate_percent?: number | null; amount_excl_tax?: number | null;
    treatment_action?: string | null; treatment_value?: number | null;
  }>;
  currency: string;
  /** #1664 — the active Base Payment Methods and whether each can be used for this member. */
  payment_methods?: Array<{ code: string; name: string; available: boolean; reason: string | null }>;
  net_total?: number;
  tax_total?: number | null;
  /** #2860 — the commit charge broken down; its total is `amount_due`. */
  initial_payment?: InitialPaymentLike;
}

const money = (n: number, currency = 'EUR') => (currency === 'EUR' ? `${n.toFixed(2)}€` : `${n.toFixed(2)} ${currency}`);

export function ReviewChangesModal({
  productSetId, standaloneCartMemberId, open, onClose, onCommitted,
}: {
  /** The Draft (or Pending Payment) Product Set being paid… */
  productSetId?: number;
  /** …or, #3733, the member whose standalone cart of one-time Products is paid. */
  standaloneCartMemberId?: number;
  open: boolean;
  onClose: () => void;
  /** The version was activated or saved for payment: re-read the section. `checkoutUrl` is set while a payment is awaited. */
  onCommitted: (result: { activated: boolean; checkoutUrl: string | null; outcome: SubmittedCart['outcome'] }) => void;
}) {
  const t = useTranslations('members');
  const { apiFetch } = useApiClient();
  const [review, setReview] = useState<Review | null>(null);
  const [forecast, setForecast] = useState<BillingEventSimulationData | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // #4865 — the step, reason and request id of the confirmation that failed, under its error line.
  const [diagnostic, setDiagnostic] = useState<ConfirmationDiagnostic | null>(null);
  const [method, setMethod] = useState<string>('');
  const [notice, setNotice] = useState<string | null>(null);
  const standalone = productSetId == null && standaloneCartMemberId != null;
  const reviewPath = standalone
    ? `/members/${standaloneCartMemberId}/product-purchases/cart-summary`
    : `/product-sets/${productSetId}/review`;
  // A second click while the first is in flight must not reach the server.
  const inFlight = useRef(false);

  function describe(err: any): string {
    const code = err?.body?.error ?? err?.message;
    if (code === 'draft_expired') return t('review_error_expired');
    if (code === 'monei_token_missing') return t('pay_monei_no_token');
    if (code === 'edit_locked') return t('review_error_locked');
    if (code === 'cart_changed') return t('review_error_changed');
    return apiErrorMessage(err) ?? t('review_error_generic');
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setReview(null); setForecast(null); setError(null); setDiagnostic(null); setNotice(null); setMethod(''); setLoading(true);
    Promise.all([
      apiFetch<Review>(reviewPath),
      // A standalone cart has no recurring charge, so no forecast to read.
      standalone
        ? Promise.resolve(null)
        : apiFetch<BillingEventSimulationData>(`/product-sets/${productSetId}/billing-event-simulation`).catch(() => null),
    ])
      .then(([r, f]) => { if (!cancelled) { setReview(r); setForecast(f); } })
      .catch((err) => { if (!cancelled) setError(describe(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, productSetId, standaloneCartMemberId]);

  const action = confirmAction(review);
  const owes = action?.key === 'review_confirm_pay';
  const methods = review?.payment_methods ?? [];
  // #3313 — choosing a method only enables Pay; the Billing Event is written by Pay's own request.
  const chosen = chosenPaymentMethod(methods, method);
  const actions = paymentActions({ chosen: owes ? chosen : { code: '', available: true }, loading: loading || action == null, busy });
  const saveLabel = action == null
    ? t('review_confirm')
    : owes
      ? (chosen ? t(`pay_action_${chosen.code}` as any, { amount: money(action.amount ?? 0, review?.currency) }) : t('review_confirm_pay', { amount: money(action.amount ?? 0, review?.currency) }))
      : t('review_confirm');

  async function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setDiagnostic(null);
    try {
      // Revalidate and recalculate at the moment of confirmation.
      const fresh = await apiFetch<Review>(reviewPath);
      setReview(fresh);
      const next = confirmAction(fresh);
      if (!next) { setError(t('review_error_amount')); return; }
      if (next.amount !== (confirmAction(review)?.amount ?? null)) {
        // The amount moved since it was shown: the user confirms the new one.
        setError(t('review_error_changed'));
        return;
      }
      if (standalone) {
        // #3733 — the standalone cart: the purchases the Summary lists, paid with the method chosen.
        // #3845 — a cart that owes nothing (€0.00 after its Promotions) is confirmed with no method:
        // the server completes it without any payment.
        const owesNow = next.key === 'review_confirm_pay';
        if (owesNow && !chosen) { setError(t('pay_error_method_required')); return; }
        const res = await apiFetch<{ checkoutUrl?: string | null; outcome?: string }>(
          `/members/${standaloneCartMemberId}/product-purchases/checkout`,
          {
            method: 'POST',
            body: JSON.stringify({ purchase_ids: fresh.purchase_ids ?? [], ...(owesNow ? { method: chosen!.code } : {}) }),
          },
        );
        const done = cartCheckoutCommitted(res);
        if (done.outcome === 'failed') setError(t('pay_outcome_failed'));
        else if (done.outcome === 'pending' || done.outcome === 'unknown') setNotice(t(done.outcome === 'pending' ? 'pay_outcome_pending' : 'pay_outcome_unknown'));
        onCommitted(done);
        return;
      }
      try {
        // #3114 stage 3: nothing is owed (a cart that only reactivates a plan), so there is no method
        // to pick — the picker is not shown — and the cart is committed through the free activation.
        if (next.key !== 'review_confirm_pay') {
          await apiFetch(`/product-sets/${productSetId}/activate`, { method: 'POST', body: JSON.stringify({}) });
          onCommitted({ activated: true, checkoutUrl: null, outcome: 'activated' });
          return;
        }
        if (!chosen) { setError(t('pay_error_method_required')); return; }
        const res = await apiFetch<{ checkout_url?: string | null; outcome?: string }>(`/product-sets/${productSetId}/pay`, {
          method: 'POST', body: JSON.stringify({ method: chosen.code }),
        });
        if (res.outcome === 'failed') { setNotice(null); setError(t('pay_outcome_failed')); onCommitted({ activated: false, checkoutUrl: null, outcome: 'failed' }); return; }
        if (res.outcome === 'pending' || res.outcome === 'unknown') { setNotice(t(res.outcome === 'pending' ? 'pay_outcome_pending' : 'pay_outcome_unknown')); onCommitted({ activated: false, checkoutUrl: null, outcome: res.outcome }); return; }
        onCommitted({
          activated: res.outcome === 'paid', checkoutUrl: res.checkout_url ?? null,
          outcome: res.outcome === 'paid' ? 'paid' : 'awaiting',
        });
      } catch (err: any) {
        if ((err?.body?.error ?? err?.message) === 'nothing_to_pay') {
          await apiFetch(`/product-sets/${productSetId}/activate`, { method: 'POST', body: JSON.stringify({}) });
          onCommitted({ activated: true, checkoutUrl: null, outcome: 'activated' });
        } else {
          throw err;
        }
      }
    } catch (err: any) {
      setError(describe(err));
      setDiagnostic(readConfirmationDiagnostic(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (!open) return null;
  const initialItems = loading
    ? <p style={cardHintStyle}>{t('review_loading')}</p>
    : !review
      ? null
      : review.amount_due == null
        ? <p style={cardHintStyle}>{t('review_error_amount')}</p>
        // #2860 — the same Initial Payment the Summary shows, from the same read; #3285 — as the
        // compact Item / Amount list, the totals below it unchanged.
        : <InitialPaymentSection payment={review.initial_payment} compact />;
  return (
    <PaymentModal
      title={t('review_title')}
      amount={review?.amount_due ?? null}
      amountLabel={t('checkout_total_initial_payment')}
      itemsLabel={t('review_initial_payment')}
      items={initialItems}
      error={error ?? notice}
      errorDetail={error && diagnostic ? <ConfirmationErrorDetail diagnostic={diagnostic} /> : undefined}
      saving={busy}
      saveDisabled={!actions.pay}
      cancelLabel={t('cancel')}
      saveLabel={saveLabel}
      onCancel={onClose}
      onSave={confirm}
    >
      {review && (
        <div data-review-changes>
          {review.amount_due != null && owes && (
            <PaymentMethodSelect
              label={t('pay_method')}
              chooseLabel={t('pay_method_choose')}
              methods={methods}
              value={method}
              onChange={setMethod}
              disabled={busy}
              unavailableText={(m) => (m.reason === 'monei_token_missing' ? t('pay_monei_no_token') : t('pay_method_unavailable'))}
              hint={methods.some((m) => m.code === 'monei' && m.reason === 'monei_token_missing')
                ? <p style={cardHintStyle}>{t('pay_monei_no_token')}</p> : undefined}
            />
          )}

          {(() => {
            const { contracted, cancelled } = splitChanges(review.changes);
            const planCancels = review.plans_to_cancel ?? [];
            const planReactivations = review.plans_to_reactivate ?? [];
            const planCancelsNow = review.plans_to_cancel_immediately ?? [];
            const lineCancelsNow = review.lines_to_cancel_immediately ?? [];
            const list = (items: ChangeLike[]) => (
              <ul style={{ margin: '4px 0 12px', paddingLeft: 18, fontSize: 14 }}>
                {items.map((c, i) => {
                  const m = changeMessage(c);
                  return <li key={i}>{t(m.key as any, m.values as any)}</li>;
                })}
              </ul>
            );
            if (review.changes.length === 0 && planCancels.length === 0 && planReactivations.length === 0
                && planCancelsNow.length === 0 && lineCancelsNow.length === 0) {
              return (<><div style={cardSectionLabelStyle}>{t('review_changes')}</div><p style={cardHintStyle}>{t('review_no_changes')}</p></>);
            }
            return (
              <>
                <div style={cardSectionLabelStyle}>{t('review_contracted')}</div>
                {contracted.length === 0 && planReactivations.length === 0 ? <p style={cardHintStyle}>{t('review_contracted_none')}</p> : list(contracted)}
                {planReactivations.length > 0 && (
                  <ul style={{ margin: '4px 0 12px', paddingLeft: 18, fontSize: 14 }} data-review-plan-reactivations>
                    {planReactivations.map((p) => (
                      <li key={p.user_membership_id}>{t('review_plan_reactivated', { plan: p.plan_name ?? '—' })}</li>
                    ))}
                  </ul>
                )}
                <div style={cardSectionLabelStyle}>{t('review_cancelled')}</div>
                {cancelled.length === 0 && planCancels.length === 0 && planCancelsNow.length === 0 && lineCancelsNow.length === 0
                  ? <p style={cardHintStyle}>{t('review_cancelled_none')}</p> : list(cancelled)}
                {lineCancelsNow.length > 0 && (
                  <ul style={{ margin: '4px 0 12px', paddingLeft: 18, fontSize: 14 }} data-review-line-cancels-now>
                    {lineCancelsNow.map((l) => (
                      <li key={l.line_id}>{t('review_line_cancelled_immediately', { product: l.product_name ?? '—' })}</li>
                    ))}
                  </ul>
                )}
                {planCancels.length > 0 && (
                  <ul style={{ margin: '4px 0 12px', paddingLeft: 18, fontSize: 14 }} data-review-plan-cancels>
                    {planCancels.map((p) => (
                      <li key={p.user_membership_id}>{t('review_plan_cancelled', { plan: p.plan_name ?? '—' })}</li>
                    ))}
                  </ul>
                )}
                {planCancelsNow.length > 0 && (
                  <ul style={{ margin: '4px 0 12px', paddingLeft: 18, fontSize: 14 }} data-review-plan-cancels-now>
                    {planCancelsNow.map((p) => (
                      <li key={p.user_membership_id}>{t('review_plan_cancelled_immediately', { plan: p.plan_name ?? '—' })}</li>
                    ))}
                  </ul>
                )}
                {(review.center_access_warnings ?? []).length > 0 && (
                  <div role="alert" style={{ ...formErrorStyle, margin: '4px 0 12px' }} data-review-center-access-warning>
                    <strong>{t('review_center_access_warning_title')}</strong>
                    <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                      {(review.center_access_warnings ?? []).map((w) => (
                        <li key={w.member_id}>{t('review_center_access_warning_member', {
                          member: w.member_name ?? '—', centers: w.centers.map((c) => c.name).join(', '),
                        })}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            );
          })()}

          {recurringForecastShown({ standaloneCart: standalone, forecast }) && (
            <div data-review-forecast>
              <div style={cardSectionLabelStyle}>{t('review_future')}</div>
              <p style={cardHintStyle}>{t('review_future_hint')}</p>
              <ProductSetForecast forecast={forecast} loading={false} error={forecast == null} hideDetails />
            </div>
          )}
        </div>
      )}
    </PaymentModal>
  );
}
