'use client';

/**
 * #4828 stage 2 — an invoice's traceability, read from `GET /invoices/:id`: every invoice of its
 * Billing Event with the links between them, and every payment and refund behind them. Read-only:
 * issuing, rectifying and cancelling a VERI*FACTU record stay on the Billing Event. The links and
 * the wording are the Billing Event's own (`receiptsInvoicesView.ts`, `verifactuInvoiceView.ts`).
 */
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { useGym } from '@/context/GymContext';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { isFeatureFlagOn } from '@/lib/featureFlagAccess';
import { formErrorStyle, secondaryBtnSmall } from '@/components/formChrome';
import { listNameBadgeStyle } from '@/components/listChrome';
import { formatGymAmount, type GymFormatSettings } from '@/lib/gymFormat';
import { StatusBadge, fmtDateTime } from '../billing-events/BillingEventExpandedRow';
import { documentTypeKey, invoiceLinks, type RefundReceiptInfo } from '../billing-events/receiptsInvoicesView';
import { verifactuBadgeTone, verifactuStatusKey, type InvoiceRow } from '../billing-events/verifactuInvoiceView';
import { transactionStatusLabelKey } from '../billing-events/billingEventStatusLabel';
import {
  billingEventsExpandedBodyStyle, billingEventsExpandedContentStyle, billingEventsInnerCellStyle, billingEventsInnerDivider,
  billingEventsInnerHeaderCellStyle, billingEventsInnerMutedTextStyle,
} from '../billing-events/billingEventTableChrome';

type TracedInvoice = Omit<InvoiceRow, 'can_cancel_verifactu'> & {
  total: string | null;
  customer_name: string | null;
  customer_tax_id: string | null;
  has_document: boolean;
};

interface TracedTransaction {
  id: number;
  transaction_type: 'payment' | 'refund';
  status: string;
  amount: string | null;
  payment_method_name: string | null;
  refund_of_payment_request_id: number | null;
  created_at: string | null;
  completed_at: string | null;
  refund_receipt: { id: number; receipt_number: string; issued_at: string | null } | null;
}

interface Traceability {
  id: number;
  billing_event: { id: number; name: string | null; amount: string | null; member_name: string | null };
  receipt: { number: string | null; issued_at: string | null };
  invoices: TracedInvoice[];
  transactions: TracedTransaction[];
}

const cell: React.CSSProperties = { ...billingEventsInnerCellStyle, verticalAlign: 'top' };
const tableStyle: React.CSSProperties = { borderCollapse: 'collapse', fontSize: 13, width: '100%' };
const headingStyle: React.CSSProperties = { margin: '0 0 8px', fontWeight: 600, fontSize: 13 };
const TX_STATUSES = ['pending', 'completed', 'failed', 'expired', 'cancelled'];

function HeaderRow({ labels }: { labels: string[] }) {
  return (
    <thead>
      <tr style={{ borderBottom: billingEventsInnerDivider }}>
        {labels.map((l) => <th key={l} style={billingEventsInnerHeaderCellStyle}>{l}</th>)}
      </tr>
    </thead>
  );
}

export function InvoiceTraceability({ invoiceId, gymFmt }: { invoiceId: number; gymFmt: GymFormatSettings }) {
  const t = useTranslations();
  const locale = useLocale();
  const { apiFetch, pdfFetch } = useApiClient();
  const { toast } = useToast();
  const { isSuperadmin } = useGym();
  const { isImpersonating } = useImpersonation();
  const { flags } = useFeatureFlags();
  const [data, setData] = useState<Traceability | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [downloading, setDownloading] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    apiFetch<Traceability>(`/invoices/${invoiceId}`)
      .then((d) => { if (!cancelled) setData(d); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceId, attempt]);

  async function download(inv: TracedInvoice) {
    setDownloading(inv.id);
    try {
      const url = URL.createObjectURL(await pdfFetch(`/invoices/${inv.id}/pdf`));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${inv.fiscal_number ?? inv.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast(t('invoices_page.download_failed'));
    } finally {
      setDownloading(null);
    }
  }

  if (failed) {
    return (
      <div style={billingEventsExpandedBodyStyle}>
        <div role="alert" style={formErrorStyle}>{t('invoices_page.details_error')}</div>
        <button type="button" style={secondaryBtnSmall} onClick={() => setAttempt((n) => n + 1)}>{t('invoices_page.retry')}</button>
      </div>
    );
  }
  if (!data) {
    return <div role="status" style={{ ...billingEventsExpandedBodyStyle, ...billingEventsInnerMutedTextStyle }}>{t('invoices_page.loading')}</div>;
  }

  const refundReceipts: RefundReceiptInfo[] = data.transactions
    .filter((tx) => tx.refund_receipt)
    .map((tx) => ({ ...tx.refund_receipt!, payment_request_id: tx.id }));
  const rows: InvoiceRow[] = data.invoices.map((i) => ({ ...i, can_cancel_verifactu: false }));
  const money = (v: string | null) => (v == null ? '—' : formatGymAmount(Number(v), gymFmt));
  // The Billing Events page refuses its URL while its flag is off.
  const eventLinked = (isSuperadmin && !isImpersonating) || isFeatureFlagOn(flags, 'payments.billing_events');
  const eventText = t('invoices_page.billing_event', { id: data.billing_event.id });

  return (
    <div style={billingEventsExpandedContentStyle}>
      <div style={billingEventsExpandedBodyStyle}>
        <p style={{ margin: '0 0 12px', fontSize: 13 }}>
          {eventLinked ? (
            <Link href={`/${locale}/payments/billing-events?id=${data.billing_event.id}`} style={{ color: 'var(--gd-link, #6c63ff)' }}>
              {eventText}
            </Link>
          ) : eventText}
          {/* A phone hides the list's Member column, so it is read here. */}
          {data.billing_event.member_name && <> · {data.billing_event.member_name}</>}
          {data.billing_event.name && <> · {data.billing_event.name}</>}
          {' · '}{money(data.billing_event.amount)}
          {data.receipt.number && <> · {t('invoices_page.receipt', { number: data.receipt.number })}</>}
        </p>

        <h3 style={headingStyle}>{t('invoices_page.linked_invoices')}</h3>
        <div style={{ overflowX: 'auto', marginBottom: 16 }}>
          <table style={tableStyle}>
            <HeaderRow labels={[
              t('invoices_page.col_invoice'), t('invoices_page.col_type'), t('invoices_page.col_issued'), t('invoices_page.col_total'),
              t('invoices_page.col_customer'), t('billing_events_page.col_inv_verifactu'), t('invoices_page.col_actions'),
            ]} />
            <tbody>
              {data.invoices.map((inv, i) => {
                const replacedBy = inv.replaced_by_invoice_id == null ? null
                  : data.invoices.find((o) => o.id === inv.replaced_by_invoice_id)?.fiscal_number;
                const vf = inv.verifactu;
                return (
                  <tr key={inv.id} style={{ borderBottom: billingEventsInnerDivider }}>
                    <td style={cell}>
                      <div style={{ fontWeight: inv.id === data.id ? 600 : undefined }}>{inv.fiscal_number ?? '—'}</div>
                      <div style={billingEventsInnerMutedTextStyle}>#{inv.id}</div>
                      {inv.id === data.id && <div style={billingEventsInnerMutedTextStyle}>{t('invoices_page.this_invoice')}</div>}
                      {invoiceLinks(rows[i], rows, refundReceipts).map((link) => (
                        <div key={`${link.key}-${link.number}`} style={billingEventsInnerMutedTextStyle}>
                          {t(`billing_events_page.${link.key}` as any, { number: link.number })}
                        </div>
                      ))}
                      {replacedBy && (
                        <div style={billingEventsInnerMutedTextStyle}>{t('billing_events_page.doc_replaced_by', { number: replacedBy })}</div>
                      )}
                    </td>
                    <td style={cell}>
                      <span style={{ ...listNameBadgeStyle, marginLeft: 0 }}>
                        {t(`billing_events_page.${documentTypeKey(inv.invoice_type, inv.related_invoice_id != null)}` as any)}
                      </span>
                      {inv.rectification_reason && (
                        <div style={billingEventsInnerMutedTextStyle}>{t('invoices_page.reason', { reason: inv.rectification_reason })}</div>
                      )}
                    </td>
                    <td style={cell}>{fmtDateTime(inv.issued_at, gymFmt)}</td>
                    <td style={cell}>{money(inv.total)}</td>
                    <td style={cell}>
                      {inv.customer_name ?? '—'}
                      {inv.customer_tax_id && <div style={billingEventsInnerMutedTextStyle}>{inv.customer_tax_id}</div>}
                    </td>
                    <td style={cell}>
                      {[vf?.alta, vf?.anulacion].map((r) => r && (
                        <div key={r.id} style={{ marginBottom: 4 }}>
                          {r.record_type === 'anulacion' && <div style={billingEventsInnerMutedTextStyle}>{t('billing_events_page.vf_anulacion')}</div>}
                          <StatusBadge status={verifactuBadgeTone(r.submission_status)}
                            label={t(`billing_events_page.${verifactuStatusKey(r.submission_status)}` as any)} />
                        </div>
                      ))}
                      {!vf && <span style={billingEventsInnerMutedTextStyle}>{t('billing_events_page.vf_none')}</span>}
                    </td>
                    <td style={cell}>
                      {inv.has_document ? (
                        <button type="button" style={secondaryBtnSmall} disabled={downloading === inv.id}
                          aria-label={t('invoices_page.download_invoice', { number: inv.fiscal_number ?? inv.id })}
                          onClick={() => download(inv)}>
                          {downloading === inv.id ? t('invoices_page.downloading') : t('invoices_page.download')}
                        </button>
                      ) : <span style={billingEventsInnerMutedTextStyle}>{t('invoices_page.no_document')}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <h3 style={headingStyle}>{t('invoices_page.payments_refunds')}</h3>
        {data.transactions.length === 0 ? (
          <p style={{ ...billingEventsInnerMutedTextStyle, margin: 0 }}>{t('invoices_page.no_transactions')}</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={tableStyle}>
              <HeaderRow labels={[
                t('invoices_page.col_transaction'), t('invoices_page.col_date'), t('invoices_page.col_status'),
                t('invoices_page.col_total'), t('invoices_page.col_payment_method'),
              ]} />
              <tbody>
                {data.transactions.map((tx) => {
                  const statusKey = TX_STATUSES.includes(tx.status) ? `invoices_page.tx_${tx.status}` : transactionStatusLabelKey(tx.status);
                  return (
                    <tr key={tx.id} style={{ borderBottom: billingEventsInnerDivider }}>
                      <td style={cell}>
                        {t(tx.transaction_type === 'refund' ? 'invoices_page.refund' : 'invoices_page.payment', { id: tx.id })}
                        {tx.refund_of_payment_request_id != null && (
                          <div style={billingEventsInnerMutedTextStyle}>{t('invoices_page.refund_of', { id: tx.refund_of_payment_request_id })}</div>
                        )}
                        {tx.refund_receipt && (
                          <div style={billingEventsInnerMutedTextStyle}>
                            {t('invoices_page.refund_receipt', { number: tx.refund_receipt.receipt_number })}
                          </div>
                        )}
                      </td>
                      <td style={cell}>{fmtDateTime(tx.completed_at ?? tx.created_at, gymFmt)}</td>
                      <td style={cell}>{statusKey ? t(statusKey as any) : tx.status}</td>
                      <td style={cell}>
                        {tx.amount == null ? '—' : money(tx.transaction_type === 'refund' ? String(-Number(tx.amount)) : tx.amount)}
                      </td>
                      <td style={cell}>{tx.payment_method_name ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
