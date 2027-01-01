'use client';

// Shared Billing Event renderer: used by Payments → Billing Events and by the
// Member card's Payments tab (#2449) so both show the same details, lines and
// payment transactions from one implementation.

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { lineSourceLabelKey } from '@/lib/billingEventLineSource';
import { discountEntries, type LineReasonLike } from '../../members/productsWorkflowView';
import { LineReasonText } from '../../members/LineReasonText';
import { LineItemNotes, LineProrationNote, type LineNotesLike } from '../../members/LineNotes';
import { useApiClient } from '@/lib/apiClient';
import { retryProgressLabel } from '@/lib/retryProgress';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymAmount, formatGymDate, formatGymDateTime, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
import { ReceiptsInvoicesSection } from './InvoicesSection';
import { receiptPending } from './receiptsInvoicesView';
import { useBillingEventDocumentsChanged } from './documentsChanged';
import { billingEventStatusLabelKey, transactionStatusLabelKey } from './billingEventStatusLabel';
import { paymentActorLabel } from './paymentActorLabel';
import { NormalizedPaymentStatusBadge } from './BillingEventShared';
import { transactionResponseCells } from './transactionResponse';
import { refreshStatusErrorKey, refreshStatusPath } from './paymentStatusRefresh';
import { formErrorStyle, secondaryBtnSmall } from '@/components/formChrome';
import {
  BILLING_EVENTS_ERROR_TEXT, BILLING_EVENTS_MUTED_TEXT, BILLING_EVENTS_TABLE_COLUMNS,
  billingEventsDetailLabelStyle, billingEventsDetailValueStyle, billingEventsExpandedBodyStyle,
  billingEventsExpandedCellStyle, billingEventsExpandedContentStyle, billingEventsInnerCellStyle,
  billingEventsInnerDivider, billingEventsInnerHeaderCellStyle, billingEventsSectionToggleStyle,
} from './billingEventTableChrome';

export interface Transaction {
  id: number;
  status: string;
  amount: string | null;
  currency: string | null;
  provider: string | null;
  provider_ref: string | null;
  source: string | null;
  attempt: number | null;
  /** #4906: on an attempt of the billing run, 0 for the initial one, else which automatic retry it was. */
  retry_number?: number | null;
  max_retries?: number | null;
  payment_method_name?: string | null;
  /** #4694: the provider's response code and message, on any outcome; independent of each other. */
  response_code: string | null;
  response_message: string | null;
  notes: string | null;
  created_at: string;
  /** #4123: Last Updated — the last time the transaction's data was created or changed. */
  updated_at?: string | null;
  completed_at: string | null;
  member_name: string | null;
  plan_name: string | null;
  card_brand: string | null;
  card_last4: string | null;
  provider_status?: string | null;
  normalized_payment_status?: string | null;
  /** #2480: `refund` rows return money of the attempt they name. */
  transaction_type?: 'payment' | 'refund';
  refund_of_payment_request_id?: number | null;
  provider_refund_ref?: string | null;
  /** #2935: the Refund Receipt a completed refund was documented by. */
  refund_receipt_number?: string | null;
  /** #3605: the staff member who recorded it, or `actor_is_job` for an automated one. */
  actor?: string | null;
  actor_is_job?: boolean;
  /** #4122: a provider transaction whose status may be read back from the provider. */
  can_refresh_status?: boolean;
}

export /** #640 §2 — the read-only Billing Event details view. */
interface BillingEventDetails {
  id: number;
  member_id: number | null;
  member_name: string | null;
  user_membership_id: number | null;
  plan_name: string | null;
  /** #2940: the event's generated name; null for an event written before it. */
  name?: string | null;
  /** #3251 stage 3: the cart (`purchases`) whose checkout wrote the event; null otherwise. */
  purchase_id?: number | null;
  amount: string | null;
  currency: string | null;
  status: string | null;
  payment_status?: string | null;
  normalized_payment_status?: string | null;
  event_type: string;
  charge_type_code: string | null;
  source: string | null;
  notes: string | null;
  receipt_number: string | null;
  receipt_issued_at?: string | null;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
  failure_reason: string | null;
  /** #1474: the event's priced components, read-only. */
  lines?: { id: number; kind: string; source?: string | null; item_name: string; quantity: number; unit_amount: string | null; promotion_name: string | null; amount: string | null; reasons?: LineReasonLike[];
    /** #4696 — collected early by an initial payment: when, how much and on which Billing Event. */
    prepaid_at?: string | null; prepaid_amount?: string | null; prepaid_by_event_id?: number | null;
    /** #4696 — on that initial payment's line: the future charge it settles. */
    covers_as?: 'prepaid' | 'waived' | null; covers_date?: string | null;
    /** #4853 — the notes that explain the line, as the Summary words them; null where it has none. */
    notes?: LineNotesLike | null }[];
  can_retry: boolean;
  can_record_manual_payment: boolean;
  /** #787: the event represents money received, so a receipt may be issued for it. */
  can_issue_receipt: boolean;
  /** #4122: the latest Payment Transaction when it is a provider one (refreshable), else null. */
  refresh_status_transaction_id?: number | null;
}


// billing_date is a calendar day (not an instant), so it is not zone-shifted.
export function fmtDate(iso: string, s: GymFormatSettings) {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? formatGymDateOnly(iso, s) : formatGymDate(iso, s);
}

/** #639: an instant (billing_events.created_at) in the gym's date/time format and zone. */
export function fmtDateTime(iso: string | null, s: GymFormatSettings) {
  if (!iso) return '—';
  return formatGymDateTime(iso, s);
}

/**
 * #639: `user_memberships.next_billing_date` is a DATE column — the billing run
 * stores the day, not a time of day — so the scheduled day is rendered verbatim
 * at 00:00 rather than parsed as an instant and shifted by the viewer's timezone.
 */
export function fmtScheduledDate(date: string | null, s: GymFormatSettings) {
  if (!date) return '—';
  const day = formatGymDateOnly(date, s);
  if (day === '—') return '—';
  return `${day} ${s.time_format === '12h' ? '12:00 AM' : '00:00'}`;
}

export function fmtAmount(amount: string | null) {
  if (!amount) return '—';
  const n = parseFloat(amount);
  return isNaN(n) ? '—' : n.toFixed(2);
}


// ── Status badge ──────────────────────────────────────────────────────────────

export const STATUS_COLORS: Record<string, { bg: string; text: string }> = {
  paid:      { bg: '#dcfce7', text: '#166534' },
  failed:    { bg: '#fee2e2', text: '#991b1b' },
  // #3603: an Overdue event (#3566) wears the Failed red; display only.
  overdue:   { bg: '#fee2e2', text: '#991b1b' },
  pending:   { bg: '#ffedd5', text: '#9a3412' },
  scheduled: { bg: '#fef9c3', text: '#92400e' },
  recorded:  { bg: '#e0f2fe', text: '#075985' },
  cancelled: { bg: '#f3f4f6', text: '#374151' },
  // #3332: a waiver settles nothing with money; the neutral tone of `cancelled`.
  waived:    { bg: '#f3f4f6', text: '#374151' },
  // #2480 follow-up: money returned, not a failure (the neutral blue of `recorded`).
  refunded:           { bg: '#e0f2fe', text: '#075985' },
  partially_refunded: { bg: '#e0f2fe', text: '#075985' },
};

export function StatusBadge({ status, label }: { status: string; label: string }) {
  const c = STATUS_COLORS[status] ?? { bg: '#f3f4f6', text: '#374151' };
  return (
    <span style={{
      display: 'inline-block', padding: '2px 8px', borderRadius: 12,
      fontSize: 12, fontWeight: 600, background: c.bg, color: c.text,
    }}>
      {label}
    </span>
  );
}

// ── Expanded row: Details + Manual payment card + Transactions ────────────────

const detailLabelStyle = billingEventsDetailLabelStyle;
const detailValueStyle = billingEventsDetailValueStyle;
/** A value cell of the expanded content's own tables (#4359). */
const cell = billingEventsInnerCellStyle;
/** #4853: a note beneath a Billing Event Line, as its treatments are drawn. */
const lineNoteStyle: React.CSSProperties = { color: BILLING_EVENTS_MUTED_TEXT, display: 'block', fontSize: 12 };

export function CollapsibleSection({ title, defaultOpen, actions, open: controlledOpen, onOpenChange, children }: {
  title: string;
  defaultOpen: boolean;
  /** #2806: a section's own actions, right-aligned in its header and shown whether it is open or not. */
  actions?: React.ReactNode;
  /** Controlled open state, for a section whose actions must be able to open it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}) {
  // #2451: Transaction Details and Payment Transactions start collapsed, Billing Event Lines expanded.
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = controlledOpen ?? ownOpen;
  const toggle = () => { setOwnOpen(!open); onOpenChange?.(!open); };
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, margin: '0 0 8px' }}>
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          style={billingEventsSectionToggleStyle}
        >
          <span aria-hidden>{open ? '▾' : '▸'}</span>
          {title}
        </button>
        {actions && (
          <div style={{ marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>{actions}</div>
        )}
      </div>
      {open && children}
    </div>
  );
}

function DetailField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={detailLabelStyle}>{label}</div>
      <div style={detailValueStyle}>{children}</div>
    </div>
  );
}

/**
 * #640: one expanded component per row serving both `Details` (read-only) and
 * the inline Manual payment card — the Inline row CRUD rule in
 * docs/feature-patterns.md, so Details never becomes a second surface to keep
 * in sync. `refreshToken` re-fetches after an action changes the event.
 */
export function ExpandedRow({
  billingEvent,
  onChanged,
  canWrite,
  readOnlyTitle,
  t,
  asCell = true,
}: {
  billingEvent: { id: number | null; refund_receipts?: { id: number; receipt_number: string; issued_at?: string | null }[] };
  onChanged: () => void;
  canWrite: boolean;
  readOnlyTitle?: string;
  t: ReturnType<typeof useTranslations>;
  /** false: render a plain block (Member card) instead of a table cell. */
  asCell?: boolean;
}) {
  const billingEventId = billingEvent.id!;
  const gymFmt = useGymFormatSettings();
  const { apiFetch } = useApiClient();
  const [details, setDetails] = useState<BillingEventDetails | null>(null);
  const [rows, setRows] = useState<Transaction[] | null>(null);
  const [loading, setLoading] = useState(true);
  /** #4122: which refresh is running (`'event'` or a transaction id) and the last refusal. */
  const [refreshing, setRefreshing] = useState<'event' | number | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  /** `quiet`: re-read in place (#2885), without unmounting the sections behind a loading line. */
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [d, tx] = await Promise.all([
        apiFetch<BillingEventDetails>(`/payments/billing-events/${billingEventId}`),
        apiFetch<{ items: Transaction[] }>(`/payments/billing-events/${billingEventId}/transactions`),
      ]);
      setDetails(d);
      setRows(tx.items);
    } catch {
      if (!quiet) {
        setDetails(null);
        setRows([]);
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billingEventId]);

  useEffect(() => { load(); }, [load]);

  /** #4122: asks the provider again; the rows shown are re-read from the API, never patched here. */
  const refreshStatus = async (key: 'event' | number) => {
    setRefreshing(key);
    setRefreshError(null);
    try {
      await apiFetch(refreshStatusPath(key === 'event' ? { billingEventId } : { transactionId: key }), { method: 'POST' });
      await load(true);
      onChanged();
    } catch (err) {
      setRefreshError(t(`billing_events_page.${refreshStatusErrorKey(err)}` as any));
    } finally {
      setRefreshing(null);
    }
  };
  const refreshButton = (key: 'event' | number) => (
    <button
      type="button"
      style={{ ...secondaryBtnSmall, opacity: refreshing != null ? 0.6 : 1, cursor: refreshing != null ? 'wait' : 'pointer' }}
      disabled={refreshing != null}
      aria-busy={refreshing === key}
      onClick={() => refreshStatus(key)}
    >
      {refreshing === key ? t('billing_events_page.refresh_status_running') : t('billing_events_page.refresh_status')}
    </button>
  );
  const showTxActions = canWrite && (rows ?? []).some((tx) => tx.can_refresh_status);
  // #2885: a receipt issued from the ⋮ menu shows its number here without a reload.
  useBillingEventDocumentsChanged(billingEventId, () => { load(true); });

  // #4711: both states sit in the one block that cannot resize the table's columns.
  const asRowCell = (content: React.ReactNode) => (asCell ? (
    <td colSpan={BILLING_EVENTS_TABLE_COLUMNS} style={billingEventsExpandedCellStyle}>
      <div style={billingEventsExpandedContentStyle}>{content}</div>
    </td>
  ) : <>{content}</>);

  if (loading) {
    return asRowCell(
      <div style={{ padding: '12px 16px', fontSize: 13, color: BILLING_EVENTS_MUTED_TEXT }}>{t('billing_events_page.loading')}</div>,
    );
  }

  const body = (
      <div style={billingEventsExpandedBodyStyle}>
        {/* ── Details (read-only) ── */}
        {details && (
          <CollapsibleSection title={t('billing_events_page.details_heading')} defaultOpen={false}>
            <div style={{
              display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
              gap: 10, marginBottom: 16,
            }}>
              <DetailField label={t('billing_events_page.det_id')}>{details.id}</DetailField>
              <DetailField label={t('billing_events_page.det_member')}>{details.member_name ?? '—'}</DetailField>
              <DetailField label={t('billing_events_page.det_event_name')}>{details.name ?? '—'}</DetailField>
              <DetailField label={t('billing_events_page.det_plan')}>{details.plan_name ?? '—'}</DetailField>
              <DetailField label={t('billing_events_page.det_purchase')}>{details.purchase_id ?? '—'}</DetailField>
              <DetailField label={t('billing_events_page.det_amount')}>
                {fmtAmount(details.amount)} {details.currency ?? ''}
              </DetailField>
              <DetailField label={t('billing_events_page.det_status')}>
                {(() => {
                  // #3570: the list's own label rule, so a status with no label reads `—`, never a key.
                  const key = billingEventStatusLabelKey(details);
                  return key ? <StatusBadge status={details.status ?? ''} label={t(key as any)} /> : '—';
                })()}
              </DetailField>
              <DetailField label={t('billing_events_page.det_normalized_payment_status')}>
                {details.normalized_payment_status
                  ? <StatusBadge status={details.normalized_payment_status === 'completed' ? 'paid' : details.normalized_payment_status === 'pending' ? 'pending' : 'failed'} label={t(`billing_events_page.normalized_${details.normalized_payment_status}` as any)} />
                  : '—'}
              </DetailField>
              <DetailField label={t('billing_events_page.det_payment_status')}>
                {details.payment_status ?? '—'}
              </DetailField>
              <DetailField label={t('billing_events_page.det_event_type')}>{details.event_type}</DetailField>
              <DetailField label={t('billing_events_page.det_charge_type')}>{details.charge_type_code ?? '—'}</DetailField>
              <DetailField label={t('billing_events_page.det_source')}>{details.source ?? '—'}</DetailField>
              <DetailField label={t('billing_events_page.det_created_at')}>{fmtDateTime(details.created_at, gymFmt)}</DetailField>
              <DetailField label={t('billing_events_page.det_created_by')}>
                {details.created_by ?? t('billing_events_page.actor_system')}
              </DetailField>
              <DetailField label={t('billing_events_page.det_modified_at')}>{fmtDateTime(details.modified_at, gymFmt)}</DetailField>
              <DetailField label={t('billing_events_page.det_modified_by')}>{details.modified_by ?? '—'}</DetailField>
              <DetailField label={t('billing_events_page.det_receipt')}>{details.receipt_number ?? '—'}</DetailField>
              {details.failure_reason && (
                <DetailField label={t('billing_events_page.det_failure_reason')}>
                  <span style={{ color: BILLING_EVENTS_ERROR_TEXT }}>{details.failure_reason}</span>
                </DetailField>
              )}
              {details.notes && (
                <DetailField label={t('billing_events_page.det_notes')}>{details.notes}</DetailField>
              )}
            </div>
            {canWrite && details.refresh_status_transaction_id != null && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
                {refreshButton('event')}
              </div>
            )}
            {/* #3300: View Audit Log lives in the ⋮ → Details modal. */}
          </CollapsibleSection>
        )}

        {/* ── Billing event lines (#1474, read-only) ── */}
        {details?.lines && details.lines.length > 0 && (
          <CollapsibleSection title={t('billing_events_page.lines_heading')} defaultOpen>
            <table style={{ borderCollapse: 'collapse', fontSize: 13, width: '100%', marginBottom: 16 }}>
              <thead>
                <tr style={{ borderBottom: billingEventsInnerDivider }}>
                  {(['col_line_item', 'col_line_source', 'col_line_quantity', 'col_line_unit', 'col_line_total'] as const).map((k) => (
                    <th key={k} style={billingEventsInnerHeaderCellStyle}>
                      {t(`billing_events_page.${k}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {details.lines.map((l) => (
                  <tr key={l.id} style={{ borderBottom: billingEventsInnerDivider }}>
                    <td style={cell}>
                      {l.item_name}
                      {l.notes && <LineItemNotes line={{ ...l.notes, quantity: l.quantity }} style={lineNoteStyle} />}
                      {(l.reasons ?? []).length === 0
                        ? l.promotion_name && <span style={{ color: BILLING_EVENTS_MUTED_TEXT }}> ({l.promotion_name})</span>
                        : discountEntries({ discount: 0, promotion_name: null, treatment_action: null, treatment_value: null, reasons: l.reasons } as any)
                          // #3284 — the treatments Save & Pay persisted on the line, typed as the Initial Payment showed them.
                          .map((e, k) => (
                            <span key={k} data-line-reason={e.typeKey ?? ''} style={{ color: BILLING_EVENTS_MUTED_TEXT, display: 'block', fontSize: 12 }}>
                              <LineReasonText entry={e} translate={(k, v) => t(`members.${k}`, v as any)} formatAmount={(n) => formatGymAmount(n, gymFmt)} />
                            </span>
                          ))}
                      {l.notes && <LineProrationNote proration={l.notes.proration} style={lineNoteStyle} />}
                      {l.prepaid_at && (
                        <span data-line-prepaid style={{ color: BILLING_EVENTS_MUTED_TEXT, display: 'block', fontSize: 12 }}>
                          {t('billing_events_page.line_prepaid', {
                            date: formatGymDate(l.prepaid_at, gymFmt), amount: `${fmtAmount(l.prepaid_amount ?? '0')} ${details.currency ?? ''}`, event: l.prepaid_by_event_id ?? '—',
                          })}
                        </span>
                      )}
                      {l.covers_as && l.covers_date && (
                        <span data-line-covers={l.covers_as} style={{ color: BILLING_EVENTS_MUTED_TEXT, display: 'block', fontSize: 12 }}>
                          {t(l.covers_as === 'prepaid' ? 'billing_events_page.line_covers_prepaid' : 'billing_events_page.line_covers_waived',
                            { date: formatGymDateOnly(l.covers_date, gymFmt) })}
                        </span>
                      )}
                    </td>
                    <td style={cell}>
                      {(() => { const key = lineSourceLabelKey(l.source); return key ? t(`billing_events_page.${key}`) : '—'; })()}
                    </td>
                    <td style={{ ...cell, fontVariantNumeric: 'tabular-nums' }}>{l.quantity}</td>
                    <td style={{ ...cell, fontVariantNumeric: 'tabular-nums' }}>
                      {l.unit_amount != null ? `${fmtAmount(l.unit_amount)} ${details.currency ?? ''}` : '—'}
                    </td>
                    <td style={{ ...cell, fontVariantNumeric: 'tabular-nums' }}>
                      {l.amount != null ? `${fmtAmount(l.amount)} ${details.currency ?? ''}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CollapsibleSection>
        )}

        {/* ── Receipts & Invoices (#2806; the VERI*FACTU records are #2648 stage 5's) ── */}
        <ReceiptsInvoicesSection
          billingEventId={billingEventId}
          gymFmt={gymFmt}
          receipt={{ number: details?.receipt_number ?? null, issuedAt: details?.receipt_issued_at ?? null }}
          receiptPending={!!details && receiptPending({ canIssueReceipt: details.can_issue_receipt, receiptNumber: details.receipt_number })}
          refundReceipts={billingEvent.refund_receipts}
        />

        {/* ── Payment transactions ── */}
        {refreshError && <p role="alert" style={{ ...formErrorStyle, margin: '0 0 12px' }}>{refreshError}</p>}
        <CollapsibleSection title={t('billing_events_page.transactions_heading')} defaultOpen={false}>
        {rows && rows.length === 0 ? (
          <p style={{ margin: 0, color: BILLING_EVENTS_MUTED_TEXT, fontSize: 13 }}>{t('billing_events_page.transactions_empty')}</p>
        ) : (
          <table style={{ borderCollapse: 'collapse', fontSize: 13, width: '100%' }}>
            <thead>
              <tr style={{ borderBottom: billingEventsInnerDivider }}>
                {(['col_tx_date', 'col_tx_updated_at', 'col_tx_status', 'col_tx_provider_status', 'col_tx_amount', 'col_tx_source', 'col_tx_actor', 'col_tx_attempt', 'col_tx_method', 'col_tx_card', 'col_tx_ref', 'col_tx_code', 'col_tx_message'] as const).map((k) => (
                  <th key={k} style={billingEventsInnerHeaderCellStyle}>
                    {t(`billing_events_page.${k}`)}
                  </th>
                ))}
                {showTxActions && (
                  <th style={billingEventsInnerHeaderCellStyle}>
                    {t('billing_events_page.col_tx_actions')}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows?.map((tx) => {
                const response = transactionResponseCells(tx);
                return (
                <tr key={tx.id} style={{ borderBottom: billingEventsInnerDivider }}>
                  <td style={{ ...cell, whiteSpace: 'nowrap' }}>{formatGymDateTime(tx.created_at, gymFmt, true)}</td>
                  <td style={{ ...cell, whiteSpace: 'nowrap' }}>{fmtDateTime(tx.updated_at ?? tx.created_at, gymFmt)}</td>
                  <td style={cell}>
                    {tx.transaction_type === 'refund' && (
                      <span style={{ marginRight: 6, padding: '1px 6px', borderRadius: 10, fontSize: 11, fontWeight: 600, background: '#ede9fe', color: '#5b21b6' }}>
                        {t('billing_events_page.tx_refund')}
                      </span>
                    )}
                    {tx.refund_receipt_number && (
                      <span style={{ marginRight: 6, color: BILLING_EVENTS_MUTED_TEXT, fontSize: 12 }}>
                        {t('billing_events_page.tx_refund_receipt', { number: tx.refund_receipt_number })}
                      </span>
                    )}
                    {(() => { const k = transactionStatusLabelKey(tx.status); return k ? t(k) : tx.status; })()}
                  </td>
                  <td style={cell}>
                    {tx.provider_status ?? '—'}{tx.normalized_payment_status && tx.normalized_payment_status !== 'error' ? ` (${tx.normalized_payment_status})` : ''}
                    {/* #4140: the provider answered the call with an explicit error. */}
                    {tx.normalized_payment_status === 'error' && (
                      <span style={{ marginLeft: 6 }}><NormalizedPaymentStatusBadge status="error" t={t} /></span>
                    )}
                  </td>
                  <td style={{ ...cell, fontVariantNumeric: 'tabular-nums' }}>
                    {tx.transaction_type === 'refund' ? '−' : ''}{fmtAmount(tx.amount)} {tx.currency ?? ''}
                  </td>
                  <td style={cell}>
                    {tx.source ?? '—'}
                    {/* What staff typed on a manual payment or a waiver; never the provider's words (#4694). */}
                    {tx.notes && <div style={{ color: BILLING_EVENTS_MUTED_TEXT, fontSize: 12 }}>{tx.notes}</div>}
                  </td>
                  <td style={cell}>{paymentActorLabel(tx, t as (k: string) => string)}</td>
                  <td style={{ ...cell, fontVariantNumeric: 'tabular-nums' }}>
                    {tx.transaction_type === 'refund' ? '—'
                      : tx.retry_number === 0 ? t('billing_events_page.tx_attempt_initial')
                        : tx.retry_number != null ? retryProgressLabel({ retry_count: tx.retry_number, max_retries: tx.max_retries })
                          : (tx.attempt ?? '—')}
                  </td>
                  <td style={cell}>{tx.payment_method_name ?? '—'}</td>
                  <td style={cell}>
                    {tx.card_brand && tx.card_last4 ? `${tx.card_brand} ···${tx.card_last4}` : '—'}
                  </td>
                  <td style={{ ...cell, color: BILLING_EVENTS_MUTED_TEXT, fontFamily: 'monospace', fontSize: 12 }}>
                    {(tx.transaction_type === 'refund' ? tx.provider_refund_ref : tx.provider_ref) ?? '—'}
                  </td>
                  <td style={{ ...cell, color: response.isError ? BILLING_EVENTS_ERROR_TEXT : BILLING_EVENTS_MUTED_TEXT }}>{response.code}</td>
                  <td style={{ ...cell, color: response.isError ? BILLING_EVENTS_ERROR_TEXT : BILLING_EVENTS_MUTED_TEXT }}>{response.message}</td>
                  {showTxActions && (
                    <td style={{ ...cell, whiteSpace: 'nowrap' }}>
                      {tx.can_refresh_status ? refreshButton(tx.id) : null}
                    </td>
                  )}
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
        </CollapsibleSection>
      </div>
  );
  return asRowCell(body);
}

