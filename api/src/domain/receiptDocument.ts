/**
 * #4151 — what a receipt PDF says about itself and about how it was paid.
 *
 * A receipt (`YYYY-NNNN`, #787) documents money received; it is **not** a
 * simplified invoice, which is its own fiscal document (`invoices`, #2567)
 * with its own series. The receipt used to be titled `FACTURA SIMPLIFICADA`
 * and always printed `Pagado en efectivo`, whatever the payment was.
 *
 * Pure: the document language is the member's (`invoiceLanguage()`, the rule
 * the invoices follow) and the payment method is the one the event's completed
 * Payment Transaction recorded (`payment_requests.method` + `source`), never a
 * default and never the member's Default Payment Method.
 */
import type { InvoiceLanguage } from './billingInvoice';

/** How the money a receipt documents was collected, as the receipt words it. */
export type ReceiptPaymentMethod =
  | 'cash'            // staff recorded a cash payment
  | 'card_terminal'   // staff recorded a payment on an external card terminal
  | 'card_automatic'  // the stored card charged without the member (nightly run, staff Retry)
  | 'card_online'     // the member paid on the hosted payment page
  | 'unknown';        // no completed attempt names a method: say it was paid, never how

/** The completed attempt's own facts; `null` when the event has none. */
export interface ReceiptPaymentAttempt { method: string | null; source: string | null }

export function receiptPaymentMethod(attempt: ReceiptPaymentAttempt | null): ReceiptPaymentMethod {
  switch (attempt?.method) {
    case 'cash': return 'cash';
    case 'card_terminal': return 'card_terminal';
    case 'provider':
      return attempt.source === 'billing_run' || attempt.source === 'retry' ? 'card_automatic' : 'card_online';
    default: return 'unknown';
  }
}

interface ReceiptLabels {
  title: string;
  date: string;
  customer: string;
  concept: string;
  qty: string;
  rate: string;
  lineTax: string;
  amount: string;
  net: string;
  tax: string;
  total: string;
  footer: string;
  defaultCustomer: string;
  method: Record<ReceiptPaymentMethod, string>;
}

const LABELS: Record<InvoiceLanguage, ReceiptLabels> = {
  en: {
    title: 'RECEIPT', date: 'Date', customer: 'Customer', concept: 'Concept', qty: 'Qty', rate: 'VAT %',
    lineTax: 'VAT', amount: 'Amount', net: 'Net', tax: 'VAT', total: 'TOTAL',
    footer: 'This document is a payment receipt. It is not an invoice.',
    defaultCustomer: 'Member',
    method: {
      cash: 'Paid in cash',
      card_terminal: 'Paid by card (card terminal)',
      card_automatic: 'Paid by card (automatic charge)',
      card_online: 'Paid by card (online)',
      unknown: 'Paid',
    },
  },
  es: {
    title: 'RECIBO', date: 'Fecha', customer: 'Cliente', concept: 'Concepto', qty: 'Cant.', rate: '% IVA',
    lineTax: 'Cuota IVA', amount: 'Importe', net: 'Base imponible', tax: 'IVA', total: 'TOTAL',
    footer: 'Este documento es un recibo de pago. No es una factura.',
    defaultCustomer: 'Miembro',
    method: {
      cash: 'Pagado en efectivo',
      card_terminal: 'Pagado con tarjeta (TPV)',
      card_automatic: 'Pagado con tarjeta (cobro automático)',
      card_online: 'Pagado con tarjeta (en línea)',
      unknown: 'Pagado',
    },
  },
  ca: {
    title: 'REBUT', date: 'Data', customer: 'Client', concept: 'Concepte', qty: 'Quant.', rate: '% IVA',
    lineTax: 'Quota IVA', amount: 'Import', net: 'Base imposable', tax: 'IVA', total: 'TOTAL',
    footer: 'Aquest document és un rebut de pagament. No és una factura.',
    defaultCustomer: 'Membre',
    method: {
      cash: 'Pagat en efectiu',
      card_terminal: 'Pagat amb targeta (TPV)',
      card_automatic: 'Pagat amb targeta (cobrament automàtic)',
      card_online: 'Pagat amb targeta (en línia)',
      unknown: 'Pagat',
    },
  },
};

export function receiptLabels(lang: InvoiceLanguage): ReceiptLabels {
  return LABELS[lang];
}
