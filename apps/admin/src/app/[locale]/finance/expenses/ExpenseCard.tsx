'use client';

/**
 * #4833 — one expense of the list: its summary and, expanded, its lines (open), its payments and
 * its documents (closed) and the rest of its header. Expanding only reads; every change starts in a ⋮.
 */
import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CardDetailRow } from '@/components/CardDetailRow';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { DataTable, type Column } from '@/components/DataTable';
import { StatusBadge } from '@/components/StatusBadge';
import {
  bodyTextColor, cardExpandCaretStyle, cardExpandToggleStyle, cardMutedTextStyle, cardSectionDividedStyle, cardSectionLabelStyle,
  cardSectionStyle, formErrorStyle, itemNameTextStyle, mutedTextColor, secondaryBtnSmall, separatorColor,
} from '@/components/formChrome';
import { cardSurfaceStyle } from '@/components/ui';
import { formatGymAmount, formatGymDateOnly, formatGymNumber, type GymFormatSettings } from '@/lib/gymFormat';
import type { ExpensePaymentStatus } from './expenseFilters';
import type { ExpenseDetail, ExpenseLine, ExpenseRow } from './expenseModel';

/** The payment status in the app's one badge palette. */
const PAYMENT_BADGE: Record<ExpensePaymentStatus, string> = { unpaid: 'pending', partially_paid: 'in_progress', paid: 'completed' };
/** Likewise for the expense's own status. */
const STATUS_BADGE = { draft: 'draft', confirmed: 'active', cancelled: 'cancelled' } as const;

/** The sections that start closed. */
export interface ExpenseSections { payments: boolean; documents: boolean }

/** `null` while it loads. */
export type LoadedExpense = ExpenseDetail | 'error' | null;

export function ExpenseCard({ expense, detail, expanded, gymFmt, menuItems, openSections, onToggleSection, onToggle, onRetry, form, renderPayments, renderDocuments }: {
  expense: ExpenseRow;
  detail: LoadedExpense;
  expanded: boolean;
  gymFmt: GymFormatSettings;
  menuItems: ContextMenuItem[];
  openSections: ExpenseSections;
  onToggleSection: (section: keyof ExpenseSections) => void;
  onToggle: () => void;
  onRetry: () => void;
  /** The edit form, which takes the place of the expanded card. */
  form: React.ReactNode | null;
  renderPayments: (detail: ExpenseDetail) => React.ReactNode;
  renderDocuments: (detail: ExpenseDetail) => React.ReactNode;
}) {
  const t = useTranslations('expenses_page');
  const money = (v: string) => formatGymAmount(Number(v), gymFmt);
  const facts: [string, React.ReactNode][] = [
    [t('col_number'), expense.number ?? '—'],
    [t('col_category'), expense.categories.length > 0 ? expense.categories.join(', ') : '—'],
    [t('col_base'), money(expense.base_amount)],
    [t('col_tax'), money(expense.tax_amount)],
    [t('col_deductible'), money(expense.deductible_tax_amount)],
    [t('col_due_date'), formatGymDateOnly(expense.due_date, gymFmt)],
    [t('col_total_paid'), money(expense.total_paid)],
  ];

  return (
    <div style={{ ...cardSurfaceStyle, marginBottom: 10 }} data-expense={expense.id}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '12px 16px' }}>
        <div
          role="button" tabIndex={0} aria-expanded={expanded} aria-label={expense.name}
          onClick={onToggle}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); } }}
          style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginBottom: 10 }}>
            <span aria-hidden style={cardExpandCaretStyle}>{expanded ? '▾' : '▸'}</span>
            <span style={{ ...itemNameTextStyle, fontWeight: 600, fontSize: 16, minWidth: 0, overflowWrap: 'anywhere' }}>{expense.name}</span>
            <StatusBadge themed status={STATUS_BADGE[expense.status]} label={t(`status_${expense.status}` as any)} />
            {/* A cancelled expense is not owed. */}
            {expense.status !== 'cancelled' && (
              <StatusBadge themed status={PAYMENT_BADGE[expense.payment_status]} label={t(`payment_${expense.payment_status}` as any)} />
            )}
          </div>
          <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '8px 16px' }}>
            {facts.map(([label, value]) => (
              <div key={label} style={{ minWidth: 0 }}>
                <dt style={{ fontSize: 12, color: mutedTextColor }}>{label}</dt>
                <dd style={{ margin: 0, fontSize: 14, color: bodyTextColor, overflowWrap: 'anywhere' }}>{value}</dd>
              </div>
            ))}
          </dl>
        </div>
        <ContextMenu items={menuItems} ariaLabel={t('actions_for', { name: expense.name })} />
      </div>

      {(expanded || form) && (
        <div style={{ borderTop: `1px solid ${separatorColor}`, padding: '16px 16px 4px' }}>
          {detail === null ? (
            <p style={{ ...cardMutedTextStyle, marginBottom: 12 }}>{t('loading')}</p>
          ) : detail === 'error' ? (
            <div style={{ marginBottom: 12 }}>
              <p role="alert" style={{ ...formErrorStyle, margin: '0 0 10px' }}>{t('details_error')}</p>
              <button type="button" style={secondaryBtnSmall} onClick={onRetry}>{t('retry')}</button>
            </div>
          ) : form ? (
            <div style={{ marginBottom: 12 }}>{form}</div>
          ) : (
            <ExpandedExpense
              detail={detail} gymFmt={gymFmt} payments={renderPayments(detail)} documents={renderDocuments(detail)}
              openSections={openSections} onToggleSection={onToggleSection}
            />
          )}
        </div>
      )}
    </div>
  );
}

function ExpandedExpense({ detail, gymFmt, payments, documents, openSections, onToggleSection }: {
  detail: ExpenseDetail;
  gymFmt: GymFormatSettings;
  payments: React.ReactNode;
  documents: React.ReactNode;
  openSections: ExpenseSections;
  onToggleSection: (section: keyof ExpenseSections) => void;
}) {
  const t = useTranslations('expenses_page');
  const [linesOpen, setLinesOpen] = useState(true);
  return (
    <>
      <CollapsibleSection first title={`${t('section_lines')} (${detail.lines.length})`} open={linesOpen} onToggle={() => setLinesOpen((o) => !o)}>
        <ExpenseLines lines={detail.lines} gymFmt={gymFmt} />
      </CollapsibleSection>
      <CollapsibleSection title={`${t('section_payments')} (${detail.payments.length})`} open={openSections.payments} onToggle={() => onToggleSection('payments')}>
        {payments}
      </CollapsibleSection>
      <CollapsibleSection title={`${t('section_documents')} (${detail.documents.length})`} open={openSections.documents} onToggle={() => onToggleSection('documents')}>
        {documents}
      </CollapsibleSection>
      <div style={cardSectionDividedStyle}>
        <div style={cardSectionLabelStyle}>{t('section_other')}</div>
        <CardDetailRow label={t('issue_date')} value={formatGymDateOnly(detail.issue_date, gymFmt)} />
        <CardDetailRow label={t('col_total')} value={formatGymAmount(Number(detail.total_amount), gymFmt)} />
        <CardDetailRow label={t('notes')} value={<span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail.notes ?? '—'}</span>} />
      </div>
    </>
  );
}

function CollapsibleSection({ title, open, onToggle, first = false, children }: {
  title: string;
  open: boolean;
  onToggle: () => void;
  first?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div style={first ? cardSectionStyle : cardSectionDividedStyle}>
      <button type="button" aria-expanded={open} onClick={onToggle} style={cardExpandToggleStyle}>
        <span aria-hidden style={cardExpandCaretStyle}>{open ? '▾' : '▸'}</span>
        <span style={{ ...cardSectionLabelStyle, marginBottom: 0 }}>{title}</span>
      </button>
      {open && <div style={{ marginTop: 10 }}>{children}</div>}
    </div>
  );
}

function ExpenseLines({ lines, gymFmt }: { lines: ExpenseLine[]; gymFmt: GymFormatSettings }) {
  const t = useTranslations('expenses_page');
  const money = (v: string, decimals?: number) => formatGymAmount(Number(v), gymFmt, decimals);
  const percent = (v: string) => `${formatGymNumber(Number(v), gymFmt)} %`;
  const columns: Column<ExpenseLine>[] = [
    { header: t('line_description'), mobile: 'name', title: (l) => l.description, render: (l) => l.description },
    { header: t('col_category'), mobile: 'secondary', render: (l) => l.category_name ?? '—' },
    { header: t('quantity'), mobile: 'secondary', render: (l) => formatGymNumber(Number(l.quantity), gymFmt, 3) },
    { header: t('unit_price'), mobile: 'secondary', render: (l) => money(l.unit_price, 4) },
    { header: t('discount'), mobile: 'secondary', render: (l) => percent(l.discount_percent) },
    { header: t('col_base'), mobile: 'secondary', render: (l) => money(l.base_amount) },
    { header: t('col_tax'), mobile: 'secondary', render: (l) => `${money(l.tax_amount)} (${percent(l.tax_rate)})` },
    { header: t('col_deductible'), mobile: 'secondary', render: (l) => `${money(l.deductible_tax_amount)} (${percent(l.deductible_tax_rate)})` },
  ];
  return <DataTable columns={columns} rows={lines} rowKey={(l) => l.id} loadingText="" emptyText="" themedCellText />;
}
