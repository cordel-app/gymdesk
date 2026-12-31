'use client';

// #2571 — the Billing Event *header* and its payment actions, shared by
// Payments → Billing Events (a table row) and the Member card's Payments tab
// (the same table since the #2449 follow-up), the way `ExpandedRow` already is (#2449). Neither surface keeps a
// copy of the status labels, the per-action flags or the Pay Cash / Pay Card /
// Retry / Waive flow: whether an action is offered is the API's flag.

import React, { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import { retryProgressLabel } from '@/lib/retryProgress';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { ExpandedRow, StatusBadge, fmtAmount, fmtDate, fmtDateTime } from './BillingEventExpandedRow';
import type { GymFormatSettings } from '@/lib/gymFormat';
import { PaymentActionModal } from './PaymentActionModal';
import { PayNowModal } from './PayNowModal';
import { ChangePaymentMethodModal } from './ChangePaymentMethodModal';
import { PaymentActionKind, actionRequest } from './paymentActions';
import { RefundModal } from './RefundModal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { CompleteInvoiceModal } from './CompleteInvoiceModal';
import { menuFullInvoiceBlock, menuReceiptState, extendedStatusKeys, type FullInvoiceForm } from './receiptsInvoicesView';
import { listNameBadgeStyle } from '@/components/listChrome';
import {
  BILLING_EVENTS_TABLE_COLUMNS, billingEventsCellStyle, billingEventsChevronCellStyle, billingEventsEmptyCellStyle,
  billingEventsHeaderCellStyle, billingEventsHeaderRowStyle, billingEventsMutedCellStyle, billingEventsRowStyle,
  billingEventsTableStyle, billingEventsInnerDivider,
} from './billingEventTableChrome';
import { notifyBillingEventDocumentsChanged } from './documentsChanged';
import { BillingEventDetailsModal } from './BillingEventDetailsModal';
import { billingEventStatusLabelKey } from './billingEventStatusLabel';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { linkedCartOf, type LinkedCart } from './linkedCartCancel';
import { refreshStatusErrorKey, refreshStatusPath } from './paymentStatusRefresh';
import { type BillingEventSort, type BillingEventSortKey } from './billingEventSort';
import { SortableHeaderLabel, headerAriaSort } from '@/components/SortableHeader';

type T = ReturnType<typeof useTranslations>;

export { BILLING_EVENT_STATUS_VALUES } from './billingEventStatusLabel';

/** The fields of a list row the header and the actions read. */
export interface BillingEventHeaderRow {
  id: number | null;
  /** #2940: the event's generated name, and the plan name shown for an event written before it. */
  name?: string | null;
  plan_name?: string | null;
  member_name?: string | null;
  user_membership_id?: number | null;
  amount: string | null;
  /** #4221: the net money collected (completed payments less completed refunds); the API's figure. */
  actual_amount?: string | null;
  currency?: string | null;
  event_type: string;
  /** #3332: null when the event type records no payment (no badge). */
  status: string | null;
  normalized_payment_status?: string | null;
  can_retry?: boolean;
  can_pay_cash?: boolean;
  can_pay_card?: boolean;
  can_waive?: boolean;
  first_payment?: boolean;
  /** #3442: Pay now is offered, and why it refuses (a cancelled or expired cart). */
  can_pay_now?: boolean;
  pay_now_block?: string | null;
  /** #2480: the latest attempt's payment method snapshot; #4906: the automatic retries made, of how many. */
  payment_method_name?: string | null;
  retry_count?: number;
  max_retries?: number | null;
  /** #2480: the API's flags for Cancel (pending only) and Refund (admin, flag on, money left to return). */
  can_cancel?: boolean;
  /** #4896: Change payment method is offered (a scheduled event). */
  can_change_payment_method?: boolean;
  can_refund?: boolean;
  /** #4142: the ⋮ menu's Refresh payment status (absent: no item; `disabled`: no provider reference). */
  refresh_status_action?: 'enabled' | 'disabled' | null;
  refunded_amount?: string | null;
  refund_state?: string | null;
  /** #2648 stage 6 / #3548: the ⋮ menu's View Receipt / Generate Complete Invoice. */
  receipt_number?: string | null;
  can_issue_receipt?: boolean;
  has_full_invoice?: boolean;
  /** #2935: one per completed refund, issued by the system. */
  refund_receipts?: { id: number; receipt_number: string; issued_at?: string | null }[];
  /** #3298: Full or Partial Payment / Refund, the API's own answer (#3297's rule). */
  payment_type?: 'full' | 'partial' | null;
  refund_type?: 'full' | 'partial' | null;
}

/**
 * #2940: what a Billing Event is called — its generated `name`, or, for an event
 * written before names existed, the plan name it was shown under until then. The
 * name itself is the API's (`domain/billingEventName.ts`); nothing here decides it.
 */
export function billingEventDisplayName(row: { name?: string | null; plan_name?: string | null }): string {
  return row.name ?? row.plan_name ?? '—';
}

/** The fields a row of the shared Billing Events table reads. */
export interface BillingEventsTableRow extends BillingEventHeaderRow {
  type?: 'real' | 'virtual';
  billing_date: string;
  created_at: string | null;
  /** #3605: when the event's latest Payment Transaction was created; null with none. */
  last_transaction_at?: string | null;
  /** #3605: who took the event's latest action (`actor_is_job` for a run or webhook). */
  actor?: string | null;
  actor_is_job?: boolean;
  /** #4669: the recorded payer (a Member of the gym) and that Member's own name; null when none is recorded. */
  payer_member_id?: number | null;
  payer_name?: string | null;
}

// #4259: the table's chrome (and its column count) is the shared list chrome's.
export { BILLING_EVENTS_TABLE_COLUMNS } from './billingEventTableChrome';

/**
 * #2449 follow-up: the Billing Events **table** — header, rows, chevron and
 * the expanded `ExpandedRow` — shared by Payments → Billing Events and the
 * Member card's Payments tab, so both show the same columns under the same
 * header. Presentational: the rows, the expansion state, the actions and the
 * reload are the host's.
 */
export function BillingEventsTable<R extends BillingEventsTableRow>({
  rows, gym, t, expanded, onToggle, menuItems, onChanged, canWrite, readOnlyTitle, emptyLabel, highlightedId, sort, onSort,
}: {
  rows: R[];
  gym: GymFormatSettings;
  t: T;
  expanded: Set<number>;
  onToggle: (id: number) => void;
  menuItems: (row: R) => ContextMenuItem[];
  onChanged: () => void;
  canWrite: boolean;
  readOnlyTitle?: string;
  emptyLabel: string;
  /** #3569: the event a link opened the table at, outlined and addressable as `billing-event-<id>`. */
  highlightedId?: number | null;
  /**
   * #3638: the list's current sort. With `onSort` the headers are buttons that
   * ask the host to re-sort; without them (the Member card) they are plain text.
   */
  sort?: BillingEventSort;
  onSort?: (key: BillingEventSortKey) => void;
}) {
  const th = billingEventsHeaderCellStyle;
  const td = billingEventsCellStyle;
  // #3638: a header keeps its look; only the triangle says which column sorts and how.
  function header(key: BillingEventSortKey, labelKey: string, style?: React.CSSProperties) {
    const label = t(labelKey as any);
    // #3697: the one sortable header, shared with every list that sorts.
    return (
      <th style={{ ...th, ...style }} aria-sort={onSort ? headerAriaSort(sort, key) : undefined}>
        <SortableHeaderLabel label={label} sortKey={key} sort={sort} onSort={onSort} />
      </th>
    );
  }
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={billingEventsTableStyle}>
        <thead>
          <tr style={billingEventsHeaderRowStyle}>
            <th style={{ ...th, width: 32 }} />
            {header('id', 'billing_events_page.col_id', { textAlign: 'right' })}
            {header('member', 'billing_events_page.col_member')}
            {header('event_name', 'billing_events_page.col_event_name')}
            {header('payment_method', 'billing_events_page.header_method')}
            {header('attempts', 'billing_events_page.header_attempts', { textAlign: 'right' })}
            {header('billing_date', 'billing_events_page.col_date')}
            {header('last_transaction', 'billing_events_page.col_last_transaction')}
            {header('created_at', 'billing_events_page.col_created')}
            {header('amount', 'billing_events_page.col_amount', { textAlign: 'right' })}
            {header('actual_amount', 'billing_events_page.col_actual_amount', { textAlign: 'right' })}
            {header('status', 'billing_events_page.col_status')}
            {header('normalized_payment_status', 'billing_events_page.col_normalized_payment_status')}
            {/* #4669: the Payer column names the Member who pays, never who acted. */}
            {header('payer', 'billing_events_page.col_actor')}
            <th style={{ ...th, width: 48 }}>{t('billing_events_page.col_actions')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={BILLING_EVENTS_TABLE_COLUMNS} style={billingEventsEmptyCellStyle}>
                {emptyLabel}
              </td>
            </tr>
          )}
          {rows.map((row, idx) => {
            const rowKey = row.id != null ? `real-${row.id}` : `virtual-${row.user_membership_id}-${row.billing_date}-${idx}`;
            const isExpandable = row.type !== 'virtual' && row.id != null;
            const isExpanded = isExpandable && expanded.has(row.id!);
            return (
              <React.Fragment key={rowKey}>
                <tr
                  id={row.id != null ? `billing-event-${row.id}` : undefined}
                  data-highlighted={highlightedId != null && row.id === highlightedId ? 'true' : undefined}
                  style={billingEventsRowStyle({
                    expanded: isExpanded,
                    expandable: isExpandable,
                    highlighted: highlightedId != null && row.id === highlightedId,
                  })}
                  onClick={isExpandable ? () => onToggle(row.id!) : undefined}
                  aria-expanded={isExpandable ? isExpanded : undefined}
                >
                  <td style={billingEventsChevronCellStyle}>
                    {isExpandable ? (isExpanded ? '▾' : '▸') : null}
                  </td>
                  <td style={{ ...billingEventsMutedCellStyle, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                    {row.id ?? '—'}
                  </td>
                  <td style={{ ...td, fontWeight: 500 }}>{row.member_name ?? '—'}</td>
                  <td style={billingEventsMutedCellStyle}>{billingEventDisplayName(row)}</td>
                  <td style={td}>{row.payment_method_name ?? '—'}</td>
                  <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
                    title={row.max_retries != null ? t('billing_events_page.attempts_hint', { max: row.max_retries }) : undefined}>
                    {retryProgressLabel(row)}
                  </td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>{fmtDate(row.billing_date, gym)}</td>
                  <td style={{ ...td, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    {row.last_transaction_at ? fmtDateTime(row.last_transaction_at, gym) : ''}
                  </td>
                  <td style={{ ...td, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    {fmtDateTime(row.created_at, gym)}
                  </td>
                  <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                    {billingEventAmountLabel(row)}
                  </td>
                  <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                    {billingEventActualAmountLabel(row)}
                  </td>
                  <td style={td}>
                    <BillingEventStatusBadge row={row} t={t} />
                    <BillingEventExtendedStatusChips row={row} t={t} />
                  </td>
                  <td style={td}>
                    <NormalizedPaymentStatusBadge status={row.normalized_payment_status} t={t} />
                  </td>
                  <td style={row.payer_name ? td : billingEventsMutedCellStyle}>
                    {row.payer_name ?? (row.type === 'virtual' ? '—' : t('billing_events_page.payer_not_recorded'))}
                  </td>
                  <td style={td} onClick={(e) => e.stopPropagation()}>
                    {isExpandable && (() => {
                      // #2836: a row with no applicable action gets no ⋮ at all
                      // rather than one that opens an empty menu.
                      const items = menuItems(row);
                      return items.length > 0
                        ? <ContextMenu items={items} ariaLabel={t('billing_events_page.col_actions')} />
                        : null;
                    })()}
                  </td>
                </tr>
                {isExpanded && row.id != null && (
                  <tr style={{ borderBottom: billingEventsInnerDivider }}>
                    <ExpandedRow
                      key={`${row.id}-${row.status}-${row.refunded_amount ?? ''}`}
                      billingEvent={row}
                      onChanged={onChanged}
                      canWrite={canWrite}
                      readOnlyTitle={readOnlyTitle}
                      t={t}
                    />
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface RetryResult {
  new_status: string;
  attempts: { attempt: number; status: string }[];
  membership_paused: boolean;
}

/** The label of an event's status badge (a waived event reads *Waived*). */
export function billingEventStatusLabel(row: Pick<BillingEventHeaderRow, 'status' | 'event_type'>, t: T): string {
  const key = billingEventStatusLabelKey(row);
  if (key) return t(key as any);
  return row.status ?? '';
}

export function BillingEventStatusBadge({ row, t }: { row: Pick<BillingEventHeaderRow, 'status' | 'event_type'>; t: T }) {
  // #3332: an event that records no payment (an adjustment) shows its type only.
  if (!row.status) return <>—</>;
  return <StatusBadge status={row.status} label={billingEventStatusLabel(row, t)} />;
}

/**
 * #3298 / #4166 — the Extended Status chips (Full / Partial Payment, Full /
 * Partial Refund), drawn under the primary Status and independent of it and of
 * any document. Every applicable value is drawn; nothing when no money moved.
 */
export function BillingEventExtendedStatusChips({ row, t }: {
  row: Pick<BillingEventHeaderRow, 'payment_type' | 'refund_type'>; t: T;
}) {
  const keys = extendedStatusKeys(row);
  if (keys.length === 0) return null;
  const label = t('billing_events_page.extended_status' as any);
  return (
    <div role="group" aria-label={label} title={label} style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
      {keys.map((k) => (
        <span key={k} style={listNameBadgeStyle}>{t(`billing_events_page.${k}` as any)}</span>
      ))}
    </div>
  );
}

/** The latest attempt's normalized payment status; `—` when the event has none. */
export function NormalizedPaymentStatusBadge({ status, t }: { status: string | null | undefined; t: T }) {
  if (!status) return <>—</>;
  // #2480 follow-up: a refund is money returned, not a failed payment.
  const tone = status === 'completed' ? 'paid'
    : status === 'pending' ? 'pending'
    : status === 'refunded' || status === 'partially_refunded' ? 'recorded'
    : 'failed';
  return <StatusBadge status={tone} label={t(`billing_events_page.normalized_${status}` as any)} />;
}

export function billingEventAmountLabel(row: Pick<BillingEventHeaderRow, 'amount' | 'currency'>): string {
  return `${fmtAmount(row.amount)} ${row.currency ?? ''}`.trim();
}

/** #4221: the Actual Amount cell, formatted exactly as the Amount beside it. */
export function billingEventActualAmountLabel(row: Pick<BillingEventHeaderRow, 'actual_amount' | 'currency'>): string {
  return billingEventAmountLabel({ amount: row.actual_amount ?? null, currency: row.currency });
}

/**
 * The Pay Cash / Pay Card / Retry / Waive flow. `openDetails` and `onChanged`
 * are the host's: expand the event, re-read the list.
 */
export function useBillingEventActions<R extends BillingEventHeaderRow>(opts: {
  onChanged: () => void;
  openDetails: (id: number) => void;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const { canWrite, readOnlyTitle } = useModuleAccess('PAYMENTS');
  const { onChanged, openDetails } = opts;
  /** #2648 stage 6: the ⋮ menu's document actions. */
  const [invoicing, setInvoicing] = useState<R | null>(null);
  const [invoiceBusy, setInvoiceBusy] = useState(false);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);

  async function submitCompleteInvoice(form: FullInvoiceForm) {
    if (!invoicing || invoiceBusy) return;
    const id = invoicing.id!;
    setInvoiceBusy(true);
    setInvoiceError(null);
    try {
      await apiFetch(`/payments/billing-events/${id}/invoices`, {
        method: 'POST', body: JSON.stringify({ invoice_type: 'full', ...form }),
      });
      toast(t('billing_events_page.doc_generated'), 'success');
      setInvoicing(null);
      openDetails(id);
      notifyBillingEventDocumentsChanged(id);
      onChanged();
    } catch (err: any) {
      setInvoiceError(err?.message ?? t('billing_events_page.action_error'));
    } finally {
      setInvoiceBusy(false);
    }
  }

  /** #1459: the confirmation open for a Pay Cash / Pay Card / Waive (at most one). */
  const [pending, setPending] = useState<{ kind: PaymentActionKind; row: R } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  /** #4142: the event whose latest transaction is being refreshed from the ⋮ menu. */
  const [refreshingId, setRefreshingId] = useState<number | null>(null);
  /** #2480: the event a Cancel confirmation or the Refund modal is open for. */
  const [cancelling, setCancelling] = useState<R | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  /** #3612: the pending cart the event belongs to, once the API asked to confirm cancelling both. */
  const [linkedCart, setLinkedCart] = useState<LinkedCart | null>(null);
  const gymFmt = useGymFormatSettings();
  const [refunding, setRefunding] = useState<R | null>(null);
  /** #3442: the event the Pay now modal is open for. */
  const [payingNow, setPayingNow] = useState<R | null>(null);
  /** #4896: the event the Change payment method modal is open for. */
  const [changingMethod, setChangingMethod] = useState<R | null>(null);
  /** #3300: the event `⋮ → Details` shows in its modal. */
  const [detailsId, setDetailsId] = useState<number | null>(null);

  const closePending = useCallback(() => setPending(null), []);

  /**
   * #2480: Cancel is a backend operation; the dialog's own Cancel changes nothing.
   * #3612: an event that belongs to a cart awaiting payment is refused with the cart named
   * (`linkedCartOf()`); a second confirmation then cancels both (`cancel_cart: true`), and its own
   * Cancel returns to the first dialog with nothing changed.
   */
  async function confirmCancel(cancelCart = false) {
    if (!cancelling || cancelBusy) return;
    const id = cancelling.id!;
    setCancelBusy(true);
    try {
      await apiFetch(`/payments/billing-events/${id}/cancel`, {
        method: 'POST',
        body: JSON.stringify(cancelCart ? { cancel_cart: true } : {}),
      });
      toast(t(cancelCart ? 'billing_events_page.cancel_cart_success' : 'billing_events_page.cancel_success'), 'success');
      setLinkedCart(null);
      setCancelling(null);
      openDetails(id);
      onChanged();
    } catch (err: any) {
      const cart = cancelCart ? null : linkedCartOf(err);
      if (cart) setLinkedCart(cart);
      else toast(err?.body?.message ?? err.message ?? t('billing_events_page.action_error'));
    } finally {
      setCancelBusy(false);
    }
  }


  function openAction(kind: PaymentActionKind, row: R) {
    setActionError(null);
    setPending({ kind, row });
  }

  /**
   * #640 §3: one click fires the provider charge and, on rejection, once more
   * (server-side). Two rejections pause the assigned plan, which the toast
   * says explicitly — it is a status change the admin did not ask for.
   */
  async function retryPayment(id: number) {
    setRetryingId(id);
    try {
      const result = await apiFetch<RetryResult>(`/payments/billing-events/${id}/retry`, { method: 'POST' });
      if (result.new_status === 'paid') {
        toast(t('billing_events_page.retry_success'), 'success');
      } else if (result.new_status === 'pending') {
        // In flight or unanswered: it may have been collected, so it is never shown as a rejection.
        toast(t('billing_events_page.pay_now_automated_pending'));
      } else if (result.membership_paused) {
        toast(t('billing_events_page.retry_failed_paused', { attempts: result.attempts.length }));
      } else {
        toast(t('billing_events_page.retry_failed', { attempts: result.attempts.length }));
      }
      openDetails(id);
      onChanged();
    } catch (err: any) {
      toast(err.message ?? t('billing_events_page.action_error'));
    } finally {
      setRetryingId(null);
    }
  }

  /**
   * #4142: Refresh payment status from the ⋮ menu — the expanded row's own
   * request (#4122): it asks the provider about the event's latest transaction
   * and never creates one or charges. The row and an open expansion re-read.
   */
  async function refreshPaymentStatus(id: number) {
    setRefreshingId(id);
    try {
      await apiFetch(refreshStatusPath({ billingEventId: id }), { method: 'POST' });
      toast(t('billing_events_page.refresh_status_success'), 'success');
      notifyBillingEventDocumentsChanged(id);
      onChanged();
    } catch (err) {
      toast(t(`billing_events_page.${refreshStatusErrorKey(err)}` as any));
    } finally {
      setRefreshingId(null);
    }
  }

  /**
   * #1459: Accept is the only thing that records anything. The request is the
   * server's to authorise and to refuse a second time (409); the busy flag only
   * keeps this client from sending it twice.
   */
  async function acceptAction(input: { reason: string }) {
    if (!pending || actionBusy) return;
    const { kind, row } = pending;
    const req = actionRequest(kind, {
      id: row.id!, user_membership_id: row.user_membership_id ?? null, first_payment: row.first_payment,
    }, input);
    setActionBusy(true);
    setActionError(null);
    try {
      await apiFetch(req.path, { method: 'POST', body: JSON.stringify(req.body) });
      toast(t(kind === 'waive' ? 'billing_events_page.waive_success' : 'billing_events_page.manual_success'), 'success');
      setPending(null);
      openDetails(row.id!);
      onChanged();
    } catch (err: any) {
      setActionError(err.message ?? t('billing_events_page.action_error'));
    } finally {
      setActionBusy(false);
    }
  }

  function menuItems(row: R): ContextMenuItem[] {
    const id = row.id!;
    // #3300: Details is a modal of its own (the last item below), no longer the
    // row expansion #2836 removed from the menu.
    const items: ContextMenuItem[] = [];
    // §1: payment actions are hidden — not merely disabled — where the API's
    // flags say they don't apply. Closing a confirmation never alters the
    // outstanding obligation (#1459 §2); cancelling the *event* is its own
    // backend action, offered only while it is pending (#2480).
    const busy = retryingId === id;
    // #3442: collect a Failed, Pending payment or Scheduled event now, through the method chosen in its modal.
    if (row.can_pay_now) {
      items.push({ label: t('billing_events_page.action_pay_now'), onClick: () => setPayingNow(row), disabled: !canWrite, title: readOnlyTitle });
    }
    // #4896: how a scheduled event will be collected; nothing is charged.
    if (row.can_change_payment_method) {
      items.push({ label: t('billing_events_page.action_change_method'), onClick: () => setChangingMethod(row), disabled: !canWrite, title: readOnlyTitle });
    }
    // #3442 follow-up: Pay Cash and Pay Card are not menu items any more —
    // Pay now's method choice covers both. The API still reports their flags.
    if (row.can_retry) {
      items.push({
        label: busy ? t('billing_events_page.retry_running') : t('billing_events_page.action_retry'),
        onClick: () => retryPayment(id),
        disabled: !canWrite || busy,
        title: readOnlyTitle,
      });
    }
    // #4142: shown for a provider transaction; disabled, with no explanation, when it has no provider reference.
    if (row.refresh_status_action) {
      const refreshing = refreshingId === id;
      items.push({
        label: refreshing ? t('billing_events_page.refresh_status_running') : t('billing_events_page.refresh_status'),
        onClick: () => refreshPaymentStatus(id),
        disabled: row.refresh_status_action !== 'enabled' || !canWrite || refreshing,
        title: row.refresh_status_action === 'enabled' && !canWrite ? readOnlyTitle : undefined,
      });
    }
    if (row.can_refund) {
      items.push({ label: t('billing_events_page.action_refund'), onClick: () => setRefunding(row), disabled: !canWrite, title: readOnlyTitle });
    }
    if (row.can_waive) {
      items.push({ label: t('billing_events_page.action_waive'), onClick: () => openAction('waive', row), disabled: !canWrite, title: readOnlyTitle, danger: true });
    }
    // #2648 stage 6: the event's documents. The simplified invoice has no item —
    // the system issues it; a receipt waits for the payment.
    if (row.id != null) {
      const docInput = {
        canWrite, canIssueReceipt: !!row.can_issue_receipt, receiptNumber: row.receipt_number ?? null,
        amount: row.amount, hasFullInvoice: !!row.has_full_invoice,
      };
      const fullBlock = menuFullInvoiceBlock(docInput);
      const blockTitle = (b: string | null) => b === 'gen_blocked_read_only'
        ? (readOnlyTitle ?? t('billing_events_page.gen_blocked_read_only'))
        : b ? t(`billing_events_page.${b}` as any) : undefined;
      // #3548: no Generate Receipt — the system issues it when the payment
      // completes; a missing one reads as pending. #4198: the menu views no
      // document (receipts, refund receipts and invoices are opened from the
      // Receipts & Invoices section of the expanded event).
      if (menuReceiptState(docInput) === 'pending') {
        items.push({
          label: t('billing_events_page.receipt_pending'),
          onClick: () => {},
          disabled: true,
          title: t('billing_events_page.receipt_pending_hint'),
        });
      }
      items.push({
        label: t('billing_events_page.generate_full_invoice'),
        onClick: () => { setInvoiceError(null); setInvoicing(row); },
        disabled: fullBlock != null,
        title: blockTitle(fullBlock),
      });
    }
    // #2480: Cancel the pending event itself (never a dismissed dialog).
    if (row.can_cancel) {
      items.push({ label: t('billing_events_page.action_cancel_event'), onClick: () => setCancelling(row), disabled: !canWrite, title: readOnlyTitle, danger: true });
    }
    // #3300: Details opens the event's modal (View Audit Log lives there), and is
    // always the last option (#802/#1188). A read, so no write gate.
    if (row.id != null) {
      items.push({ kind: 'details' as const, label: t('billing_events_page.action_details'), onClick: () => setDetailsId(id) });
    }
    return items;
  }

  const extraModals = (
    <>
      {payingNow && (
        <PayNowModal
          billingEventId={payingNow.id!}
          memberName={payingNow.member_name ?? '—'}
          amount={payingNow.amount ?? null}
          block={payingNow.pay_now_block ?? null}
          onClose={() => setPayingNow(null)}
          onDone={(outcome) => {
            const id = payingNow.id!;
            if (outcome === 'paid') toast(t('billing_events_page.manual_success'), 'success');
            openDetails(id);
            onChanged();
          }}
        />
      )}
      {changingMethod && (
        <ChangePaymentMethodModal
          billingEventId={changingMethod.id!}
          name={billingEventDisplayName(changingMethod)}
          amount={changingMethod.amount ?? null}
          onClose={() => setChangingMethod(null)}
          onDone={() => {
            toast(t('billing_events_page.change_method_success'), 'success');
            setChangingMethod(null);
            onChanged();
          }}
          onStale={onChanged}
        />
      )}
      {invoicing && (
        <CompleteInvoiceModal
          billingEventId={invoicing.id!}
          memberName={invoicing.member_name ?? ''}
          busy={invoiceBusy}
          error={invoiceError}
          onSubmit={submitCompleteInvoice}
          onClose={() => setInvoicing(null)}
        />
      )}
      <ConfirmDialog
        open={cancelling != null && linkedCart == null}
        title={t('billing_events_page.cancel_modal_title')}
        message={t('billing_events_page.cancel_modal_body', {
          member: cancelling?.member_name ?? '—',
          amount: cancelling ? `${fmtAmount(cancelling.amount)} ${cancelling.currency ?? 'EUR'}` : '',
        })}
        confirmLabel={cancelBusy ? t('billing_events_page.modal_working') : t('billing_events_page.cancel_modal_confirm')}
        cancelLabel={t('billing_events_page.modal_close')}
        onConfirm={() => confirmCancel()}
        onCancel={() => { if (!cancelBusy) { setCancelling(null); setLinkedCart(null); } }}
        busy={cancelBusy}
      />
      <ConfirmDialog
        open={cancelling != null && linkedCart != null}
        title={t('billing_events_page.cancel_cart_modal_title')}
        message={t('billing_events_page.cancel_cart_modal_body', {
          member: cancelling?.member_name ?? '—',
          amount: cancelling ? `${fmtAmount(cancelling.amount)} ${cancelling.currency ?? 'EUR'}` : '',
        })}
        details={linkedCart ? (
          <ul style={{ margin: 0, paddingLeft: 20, fontSize: 14, lineHeight: 1.5 }}>
            <li>
              {t('billing_events_page.cancel_cart_modal_item', {
                name: linkedCart.name ?? t('billing_events_page.cancel_cart_unnamed'),
                date: fmtDateTime(linkedCart.created_at, gymFmt),
              })}
            </li>
          </ul>
        ) : null}
        confirmLabel={cancelBusy ? t('billing_events_page.modal_working') : t('billing_events_page.cancel_cart_modal_confirm')}
        cancelLabel={t('billing_events_page.cancel_cart_modal_back')}
        onConfirm={() => confirmCancel(true)}
        onCancel={() => { if (!cancelBusy) setLinkedCart(null); }}
        busy={cancelBusy}
      />
      {refunding && (
        <RefundModal
          billingEventId={refunding.id!}
          memberName={refunding.member_name ?? '—'}
          currency={refunding.currency ?? 'EUR'}
          onClose={() => setRefunding(null)}
          onDone={(r) => {
            const id = refunding.id!;
            toast(t(r.status === 'pending' ? 'billing_events_page.refund_pending' : 'billing_events_page.refund_success', { amount: fmtAmount(r.amount) }), 'success');
            setRefunding(null);
            openDetails(id);
            onChanged();
          }}
        />
      )}
    </>
  );

  const paymentModal = pending ? (
    <PaymentActionModal
      kind={pending.kind}
      memberName={pending.row.member_name ?? '—'}
      amountLabel={`${fmtAmount(pending.row.amount)} ${pending.row.currency ?? 'EUR'}`}
      busy={actionBusy}
      error={actionError}
      onAccept={acceptAction}
      onClose={closePending}
    />
  ) : null;

  const detailsModal = <BillingEventDetailsModal billingEventId={detailsId} onClose={() => setDetailsId(null)} />;

  const modal = <>{paymentModal}{extraModals}{detailsModal}</>;

  return { menuItems, modal, closePending, canWrite, readOnlyTitle };
}
