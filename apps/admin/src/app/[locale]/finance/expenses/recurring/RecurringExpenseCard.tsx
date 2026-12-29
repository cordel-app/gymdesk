'use client';

/**
 * #4833 stage 4 — one recurring expense of the list, in the expenses' own card. It is a template, and
 * says so: the line under its name gives its schedule, and the only status is Active or Inactive. Its
 * payments and documents are those of the expenses generated from it, and are changed there.
 */
import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CardDetailRow } from '@/components/CardDetailRow';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { DataTable, type Column } from '@/components/DataTable';
import { StatusBadge } from '@/components/StatusBadge';
import { cardSectionDividedStyle, cardSectionLabelStyle, formErrorStyle } from '@/components/formChrome';
import { formatGymAmount, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
import { formatBytes } from '@/lib/mobileBuilds';
import { CollapsibleSection, ExpenseCardShell, ExpenseLines } from '../ExpenseCard';
import { useExpenseDocumentReader } from '../ExpenseDocuments';
import type { GeneratedDocument, GeneratedPayment, RecurringExpenseDetail, RecurringExpenseRow } from './recurringExpenseModel';

export function RecurringExpenseCard({ recurring, detail, expanded, gymFmt, menuItems, onToggle, onRetry, form }: {
  recurring: RecurringExpenseRow;
  /** `null` while it loads. */
  detail: RecurringExpenseDetail | 'error' | null;
  expanded: boolean;
  gymFmt: GymFormatSettings;
  menuItems: ContextMenuItem[];
  onToggle: () => void;
  onRetry: () => void;
  /** The edit form, which takes the place of the expanded card. */
  form: React.ReactNode | null;
}) {
  const t = useTranslations('expenses_page');
  const tr = useTranslations('recurring_expenses_page');
  const money = (v: string) => formatGymAmount(Number(v), gymFmt);
  const facts: [string, React.ReactNode][] = [
    [t('col_number'), recurring.number ?? '—'],
    [t('col_supplier'), recurring.supplier_name ?? '—'],
    [t('col_category'), recurring.categories.length > 0 ? recurring.categories.join(', ') : '—'],
    [t('col_base'), money(recurring.base_amount)],
    [t('col_tax'), money(recurring.tax_amount)],
    [t('col_deductible'), money(recurring.deductible_tax_amount)],
    [t('col_due_date'), formatGymDateOnly(recurring.due_date, gymFmt)],
    [t('col_total_paid'), money(recurring.total_paid)],
  ];
  const every = tr(`every_${recurring.frequency}` as any, { count: recurring.interval_count });
  const upcoming = recurring.finished ? tr('finished') : tr('next_on', { date: formatGymDateOnly(recurring.next_occurrence_date, gymFmt) });

  return (
    <ExpenseCardShell
      name={recurring.name} facts={facts} menuItems={menuItems} expanded={expanded} onToggle={onToggle} loaded={detail} onRetry={onRetry}
      badges={<StatusBadge themed status={recurring.status} label={tr(`status_${recurring.status}` as any)} />}
      subtitle={`${tr('template')} · ${every} · ${upcoming}`}
    >
      {(d) => form ?? <ExpandedRecurring detail={d} every={every} gymFmt={gymFmt} />}
    </ExpenseCardShell>
  );
}

function ExpandedRecurring({ detail, every, gymFmt }: { detail: RecurringExpenseDetail; every: string; gymFmt: GymFormatSettings }) {
  const t = useTranslations('expenses_page');
  const tr = useTranslations('recurring_expenses_page');
  const [open, setOpen] = useState({ lines: true, payments: false, documents: false });
  const toggle = (section: keyof typeof open) => () => setOpen((o) => ({ ...o, [section]: !o[section] }));
  const date = (v: string | null) => formatGymDateOnly(v, gymFmt);
  return (
    <>
      <CollapsibleSection first title={`${t('section_lines')} (${detail.lines.length})`} open={open.lines} onToggle={toggle('lines')}>
        <ExpenseLines lines={detail.lines} gymFmt={gymFmt} />
      </CollapsibleSection>
      <CollapsibleSection title={`${t('section_payments')} (${detail.payments.length})`} open={open.payments} onToggle={toggle('payments')}>
        <GeneratedPayments payments={detail.payments} gymFmt={gymFmt} />
      </CollapsibleSection>
      <CollapsibleSection title={`${t('section_documents')} (${detail.documents.length})`} open={open.documents} onToggle={toggle('documents')}>
        <GeneratedDocuments documents={detail.documents} gymFmt={gymFmt} />
      </CollapsibleSection>
      <div style={cardSectionDividedStyle}>
        <div style={cardSectionLabelStyle}>{tr('section_schedule')}</div>
        <CardDetailRow label={tr('repeats')} value={every} />
        <CardDetailRow label={tr('start_date')} value={date(detail.start_date)} />
        <CardDetailRow label={tr('next_occurrence')} value={detail.finished ? tr('finished') : date(detail.next_occurrence_date)} />
        <CardDetailRow label={tr('end_date')} value={detail.end_date ? date(detail.end_date) : tr('no_end')} />
        <CardDetailRow label={tr('payment_terms')} value={detail.payment_terms_days ?? '—'} />
      </div>
      <div style={cardSectionDividedStyle}>
        <div style={cardSectionLabelStyle}>{t('section_other')}</div>
        <CardDetailRow label={tr('total_each')} value={formatGymAmount(Number(detail.total_amount), gymFmt)} />
        <CardDetailRow label={t('notes')} value={<span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail.notes ?? '—'}</span>} />
      </div>
    </>
  );
}

function GeneratedPayments({ payments, gymFmt }: { payments: GeneratedPayment[]; gymFmt: GymFormatSettings }) {
  const t = useTranslations('expenses_page');
  const tr = useTranslations('recurring_expenses_page');
  const columns: Column<GeneratedPayment>[] = [
    {
      header: t('payment_date'), mobile: 'name', title: (p) => formatGymDateOnly(p.payment_date, gymFmt),
      render: (p) => formatGymDateOnly(p.payment_date, gymFmt),
    },
    { header: tr('of_expense'), mobile: 'secondary', render: (p) => formatGymDateOnly(p.occurrence_date, gymFmt) },
    { header: t('payment_amount'), mobile: 'secondary', render: (p) => formatGymAmount(Number(p.amount), gymFmt) },
    { header: t('payment_method'), mobile: 'secondary', render: (p) => t(`method_${p.payment_method}` as any) },
    { header: t('payment_reference'), mobile: 'secondary', render: (p) => p.reference ?? '—' },
  ];
  return <DataTable columns={columns} rows={payments} rowKey={(p) => p.id} loadingText="" emptyText={tr('no_payments')} themedCellText />;
}

function GeneratedDocuments({ documents, gymFmt }: { documents: GeneratedDocument[]; gymFmt: GymFormatSettings }) {
  const t = useTranslations('expenses_page');
  const tr = useTranslations('recurring_expenses_page');
  const readDocument = useExpenseDocumentReader();
  const [failed, setFailed] = useState(false);
  async function read(d: GeneratedDocument, how: 'open' | 'download') {
    setFailed(false);
    setFailed(!await readDocument(d.expense_id, d, how));
  }
  const columns: Column<GeneratedDocument>[] = [
    { header: t('document_name'), mobile: 'name', title: (d) => d.file_name, render: (d) => d.file_name },
    { header: tr('of_expense'), mobile: 'secondary', render: (d) => formatGymDateOnly(d.occurrence_date, gymFmt) },
    { header: t('document_type'), mobile: 'secondary', render: (d) => t(`document_type_${d.document_type}` as any) },
    { header: t('document_size'), mobile: 'secondary', render: (d) => formatBytes(d.size_bytes) },
    {
      header: '', mobile: 'actions', width: 48,
      render: (d) => (
        <ContextMenu
          ariaLabel={t('actions_for', { name: d.file_name })}
          items={[
            { label: t('document_open'), onClick: () => { read(d, 'open'); } },
            { label: t('document_download'), onClick: () => { read(d, 'download'); } },
          ]}
        />
      ),
    },
  ];
  return (
    <>
      <DataTable columns={columns} rows={documents} rowKey={(d) => d.id} loadingText="" emptyText={tr('no_documents')} themedCellText />
      {failed && <p role="alert" style={formErrorStyle}>{t('document_read_failed')}</p>}
    </>
  );
}
