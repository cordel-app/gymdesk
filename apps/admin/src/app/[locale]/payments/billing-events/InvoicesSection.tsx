'use client';

// #2806 — the Receipts & Invoices section of a Billing Event: every document
// issued for the event with its type, number, issue date, status and a View
// action. Since #2648 stage 6 it generates nothing: the simplified invoice is
// issued by the system, the receipt too (#3548: a paid event whose receipt is
// still owed shows a pending note, never an action), and Generate Complete
// Invoice is the event's ⋮ menu item (`useBillingEventActions`).
//
// #2648 stage 5 — an invoice row also carries its VERI*FACTU records: each
// record's submission status, attempts, last and next attempt and AEAT's last
// answer, kept apart from the invoice's payment status. A gym admin may cancel
// an invoice's record (Registro de Anulación) when the API offers it.

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { primaryBtnSmall } from '@/components/ui';
import {
  formControlStyle, formErrorStyle, formFieldLabelStyle, inlineActionsRowStyle, innerCardStyle, secondaryBtnSmall,
} from '@/components/formChrome';
import type { GymFormatSettings } from '@/lib/gymFormat';
import { CollapsibleSection, StatusBadge, fmtDateTime } from './BillingEventExpandedRow';
import {
  verifactuBadgeTone, verifactuResponseText, verifactuStatusKey,
  type InvoiceRow, type VerifactuRecordView,
} from './verifactuInvoiceView';
import {
  billingDocuments, documentStatusKey, documentTypeKey, type BillingDocumentRow, type ReceiptInfo,
  type RefundReceiptInfo,
} from './receiptsInvoicesView';
import { listNameBadgeStyle } from '@/components/listChrome';
import { useBillingEventDocumentsChanged } from './documentsChanged';
import {
  BILLING_EVENTS_ERROR_TEXT, BILLING_EVENTS_MUTED_TEXT, billingEventsInnerCellStyle,
  billingEventsInnerDivider, billingEventsInnerHeaderCellStyle,
} from './billingEventTableChrome';

const cell: React.CSSProperties = { ...billingEventsInnerCellStyle, verticalAlign: 'top' };

function RecordStatus({ r, t, gymFmt }: { r: VerifactuRecordView; t: ReturnType<typeof useTranslations>; gymFmt: GymFormatSettings }) {
  const response = verifactuResponseText(r);
  return (
    <div>
      <StatusBadge status={verifactuBadgeTone(r.submission_status)} label={t(`billing_events_page.${verifactuStatusKey(r.submission_status)}` as any)} />
      <div style={{ fontSize: 12, color: BILLING_EVENTS_MUTED_TEXT, marginTop: 4 }}>
        {r.invoice_kind && <>{t('billing_events_page.vf_invoice_kind', { kind: r.invoice_kind })}{' · '}</>}
        {t('billing_events_page.vf_record', { id: r.id, seq: r.chain_seq })}
        {' · '}{t('billing_events_page.vf_attempts', { count: r.submission_attempts })}
        {r.last_submission_at && <> · {t('billing_events_page.vf_last_sent', { at: fmtDateTime(r.last_submission_at, gymFmt) })}</>}
        {r.submission_status === 'retry_pending' && r.next_attempt_at && (
          <> · {t('billing_events_page.vf_next_attempt', { at: fmtDateTime(r.next_attempt_at, gymFmt) })}</>
        )}
      </div>
      {r.aeat_csv && (
        <div style={{ fontSize: 12, color: BILLING_EVENTS_MUTED_TEXT }}>{t('billing_events_page.vf_csv', { csv: r.aeat_csv })}</div>
      )}
      {response && (
        <div style={{ fontSize: 12, color: r.submission_status === 'rejected' ? BILLING_EVENTS_ERROR_TEXT : BILLING_EVENTS_MUTED_TEXT }}>
          {t('billing_events_page.vf_last_response', { text: response })}
        </div>
      )}
    </div>
  );
}

const COLUMNS = [
  'col_doc_type', 'col_inv_number', 'col_inv_issued', 'col_doc_status', 'col_inv_payment', 'col_inv_verifactu', 'col_inv_actions',
] as const;

export function ReceiptsInvoicesSection({
  billingEventId, gymFmt, receipt, refundReceipts, receiptPending = false,
}: {
  billingEventId: number;
  gymFmt: GymFormatSettings;
  receipt: ReceiptInfo;
  /** #3548: a paid, eligible event whose receipt the system has not issued yet — a note, never an action. */
  receiptPending?: boolean;
  /** #3298: the event's Refund Receipts (#2935), listed beside its other documents. */
  refundReceipts?: RefundReceiptInfo[];
}) {
  const t = useTranslations();
  const { apiFetch, pdfFetch } = useApiClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [invoices, setInvoices] = useState<InvoiceRow[] | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ invoices: InvoiceRow[] }>(`/payments/billing-events/${billingEventId}/invoices`);
      setInvoices(r.invoices);
    } catch {
      setInvoices([]);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billingEventId]);

  useEffect(() => { load(); }, [load]);
  // #2885: a receipt or complete invoice issued from the ⋮ menu appears here at
  // once — the table is re-read and opened so the new row is in view; a failed
  // issue sends no signal.
  useBillingEventDocumentsChanged(billingEventId, () => { setOpen(true); load(); });

  const documents = billingDocuments(receipt, invoices ?? [], refundReceipts ?? []);

  function openPdf(blob: Blob) {
    window.open(URL.createObjectURL(blob), '_blank');
  }

  async function view(doc: BillingDocumentRow) {
    setViewing(doc.key);
    try {
      const path = doc.invoice ? `/payments/invoices/${doc.invoice.id}/pdf`
        : doc.refundReceiptId != null ? `/payments/refund-receipts/${doc.refundReceiptId}`
        : `/payments/${billingEventId}/receipt`;
      openPdf(await pdfFetch(path, 'GET'));
    } catch (err: any) {
      toast(err?.message ?? t('billing_events_page.action_error'));
    } finally {
      setViewing(null);
    }
  }

  async function confirmCancel(invoiceId: number) {
    if (!reason.trim()) { setError(t('billing_events_page.vf_cancel_reason_required')); return; }
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/payments/invoices/${invoiceId}/verifactu/cancel`, {
        method: 'POST', body: JSON.stringify({ reason: reason.trim() }),
      });
      setCancelling(null);
      setReason('');
      toast(t('billing_events_page.vf_cancel_done'));
      await load();
    } catch (err: any) {
      setError(err?.message ?? t('billing_events_page.action_error'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <CollapsibleSection title={t('billing_events_page.invoices_heading')} defaultOpen={false}
      open={open} onOpenChange={setOpen}>
      {receiptPending && (
        <p style={{ margin: '0 0 12px', color: BILLING_EVENTS_MUTED_TEXT, fontSize: 13 }} role="status">
          {t('billing_events_page.receipt_pending_hint')}
        </p>
      )}
      {invoices == null ? (
        <p style={{ margin: '0 0 16px', color: BILLING_EVENTS_MUTED_TEXT, fontSize: 13 }}>{t('billing_events_page.loading')}</p>
      ) : documents.length === 0 ? (
        <p style={{ margin: '0 0 16px', color: BILLING_EVENTS_MUTED_TEXT, fontSize: 13 }}>{t('billing_events_page.invoices_empty')}</p>
      ) : (
        <div style={{ marginBottom: 16, overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 13, width: '100%' }}>
            <thead>
              <tr style={{ borderBottom: billingEventsInnerDivider }}>
                {COLUMNS.map((k) => (
                  <th key={k} style={billingEventsInnerHeaderCellStyle}>
                    {t(`billing_events_page.${k}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {documents.map((doc) => {
                const inv = doc.invoice;
                const statusKey = documentStatusKey(doc.status);
                return (
                  <React.Fragment key={doc.key}>
                    <tr style={{ borderBottom: billingEventsInnerDivider }}>
                      <td style={cell}>
                        {/* #3298: the concrete document type as a chip, never a generic "Invoice". */}
                        <span style={listNameBadgeStyle}>
                          {t(`billing_events_page.${documentTypeKey(doc.kind, doc.rectifying)}` as any)}
                        </span>
                      </td>
                      <td style={cell}>
                        {doc.number ?? '—'}
                        {doc.links.map((link) => (
                          <div key={`${link.key}-${link.number}`} style={{ fontSize: 12, color: BILLING_EVENTS_MUTED_TEXT, marginTop: 4 }}>
                            {t(`billing_events_page.${link.key}` as any, { number: link.number })}
                          </div>
                        ))}
                      </td>
                      <td style={cell}>{fmtDateTime(doc.issuedAt, gymFmt)}</td>
                      <td style={cell}>
                        <StatusBadge status={doc.status === 'issued' ? 'recorded' : 'pending'}
                          label={statusKey ? t(`billing_events_page.${statusKey}` as any) : doc.status} />
                        {doc.replacedByNumber && (
                          <div style={{ fontSize: 12, color: BILLING_EVENTS_MUTED_TEXT, marginTop: 4 }}>
                            {t('billing_events_page.doc_replaced_by', { number: doc.replacedByNumber })}
                          </div>
                        )}
                      </td>
                      <td style={cell}>
                        {inv
                          ? (inv.payment_status ? t(`billing_events_page.inv_payment_${inv.payment_status}` as any) : '—')
                          : doc.kind === 'refund_receipt' ? t('billing_events_page.inv_payment_refunded')
                          : t('billing_events_page.inv_payment_paid')}
                      </td>
                      <td style={cell}>
                        {!inv ? '—' : inv.verifactu?.alta ? (
                          <>
                            <RecordStatus r={inv.verifactu.alta} t={t} gymFmt={gymFmt} />
                            {inv.verifactu.anulacion && (
                              <div style={{ marginTop: 8 }}>
                                <div style={{ fontSize: 12, fontWeight: 600 }}>{t('billing_events_page.vf_anulacion')}</div>
                                <RecordStatus r={inv.verifactu.anulacion} t={t} gymFmt={gymFmt} />
                              </div>
                            )}
                          </>
                        ) : <span style={{ color: BILLING_EVENTS_MUTED_TEXT }}>{t('billing_events_page.vf_none')}</span>}
                      </td>
                      <td style={cell}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          <button type="button" style={secondaryBtnSmall} disabled={viewing === doc.key} onClick={() => view(doc)}>
                            {viewing === doc.key ? t('billing_events_page.doc_opening') : t('billing_events_page.doc_view')}
                          </button>
                          {inv?.can_cancel_verifactu && cancelling !== inv.id && (
                            <button type="button" style={secondaryBtnSmall}
                              onClick={() => { setCancelling(inv.id); setReason(''); setError(null); }}>
                              {t('billing_events_page.vf_cancel_action')}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {inv && cancelling === inv.id && (
                      <tr>
                        <td colSpan={COLUMNS.length} style={cell}>
                          <div style={innerCardStyle}>
                            <p style={{ margin: '0 0 8px', fontSize: 13 }}>{t('billing_events_page.vf_cancel_explain')}</p>
                            <label style={formFieldLabelStyle} htmlFor={`vf-cancel-${inv.id}`}>
                              {t('billing_events_page.vf_cancel_reason')}
                            </label>
                            <textarea id={`vf-cancel-${inv.id}`} rows={2} maxLength={500} value={reason}
                              onChange={(e) => setReason(e.target.value)} style={formControlStyle} />
                            {error && <div style={formErrorStyle}>{error}</div>}
                            <div style={inlineActionsRowStyle}>
                              <button type="button" style={primaryBtnSmall()} disabled={saving} onClick={() => confirmCancel(inv.id)}>
                                {saving ? t('billing_events_page.vf_cancel_working') : t('billing_events_page.vf_cancel_confirm')}
                              </button>
                              <button type="button" style={secondaryBtnSmall} disabled={saving}
                                onClick={() => { setCancelling(null); setError(null); }}>
                                {t('billing_events_page.vf_cancel_back')}
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </CollapsibleSection>
  );
}
