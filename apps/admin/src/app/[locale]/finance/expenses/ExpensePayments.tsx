'use client';

/**
 * #4833 stage 2 — an expense's payments and their inline form. `⋮ → Add payment` on the expense
 * opens a new one; each payment's own ⋮ edits or deletes it.
 */
import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu } from '@/components/ContextMenu';
import { DataTable, type Column } from '@/components/DataTable';
import {
  formControlStyle, formErrorStyle, formFieldLabelStyle, inlineActionsRowStyle, inlineEditorStyle, inlineEditorTitleStyle, secondaryBtnSmall,
} from '@/components/formChrome';
import { primaryBtnSmall } from '@/components/ui';
import { formatGymAmount, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
import { gymWallIso } from '@/lib/gymZoneTime';
import { useReadOnlyTitle } from '@/lib/useModuleAccess';
import {
  EXPENSE_PAYMENT_METHOD_VALUES, emptyPaymentForm, paymentFormFrom, paymentFormProblem, paymentPayload,
  type ExpenseDetail, type ExpensePayment, type PaymentFormValues,
} from './expenseModel';

/** Runs a write on the expense: null when it was saved, else the message to show. */
export type ExpenseWrite = (path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) => Promise<string | null>;

export function ExpensePayments({ expense, gymFmt, canWrite, adding, onAddingDone, write }: {
  expense: ExpenseDetail;
  gymFmt: GymFormatSettings;
  canWrite: boolean;
  adding: boolean;
  onAddingDone: () => void;
  write: ExpenseWrite;
}) {
  const t = useTranslations('expenses_page');
  const readOnlyTitle = useReadOnlyTitle(canWrite);
  const [editing, setEditing] = useState<ExpensePayment | null>(null);
  const [deleting, setDeleting] = useState<ExpensePayment | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    setDeleteError(await write(`/${expense.id}/payments/${deleting.id}`, 'DELETE'));
    setBusy(false);
    setDeleting(null);
  }

  const columns: Column<ExpensePayment>[] = [
    {
      header: t('payment_date'), mobile: 'name', title: (p) => formatGymDateOnly(p.payment_date, gymFmt),
      render: (p) => formatGymDateOnly(p.payment_date, gymFmt),
    },
    { header: t('payment_amount'), mobile: 'secondary', render: (p) => formatGymAmount(Number(p.amount), gymFmt) },
    { header: t('payment_method'), mobile: 'secondary', render: (p) => t(`method_${p.payment_method}` as any) },
    { header: t('payment_reference'), mobile: 'secondary', render: (p) => p.reference ?? '—' },
    {
      header: '', mobile: 'actions', width: 48,
      render: (p) => (
        <ContextMenu
          ariaLabel={t('payment_actions', { date: formatGymDateOnly(p.payment_date, gymFmt) })}
          items={[
            {
              kind: 'edit' as const, label: t('edit'), disabled: !canWrite, title: readOnlyTitle,
              onClick: () => { onAddingDone(); setDeleteError(null); setEditing(p); },
            },
            {
              kind: 'delete' as const, label: t('delete'), danger: true, disabled: !canWrite, title: readOnlyTitle,
              onClick: () => { setDeleteError(null); setDeleting(p); },
            },
          ]}
        />
      ),
    },
  ];

  return (
    <div>
      <DataTable
        columns={columns} rows={expense.payments} rowKey={(p) => p.id}
        loadingText="" emptyText={t('no_payments')} themedCellText
      />
      {deleteError && <p role="alert" style={formErrorStyle}>{deleteError}</p>}
      {adding ? (
        <PaymentForm
          key="new" idPrefix={`expense-${expense.id}-payment-new`} title={t('new_payment')}
          initial={emptyPaymentForm(gymWallIso(new Date(), gymFmt.time_zone).slice(0, 10), expense.payment_method)}
          onCancel={onAddingDone}
          onSave={async (values) => {
            const refused = await write(`/${expense.id}/payments`, 'POST', paymentPayload(values));
            if (!refused) onAddingDone();
            return refused;
          }}
        />
      ) : editing && (
        <PaymentForm
          key={editing.id} idPrefix={`expense-${expense.id}-payment-${editing.id}`} title={t('edit_payment')}
          initial={paymentFormFrom(editing)}
          onCancel={() => setEditing(null)}
          onSave={async (values) => {
            const refused = await write(`/${expense.id}/payments/${editing.id}`, 'PUT', paymentPayload(values));
            if (!refused) setEditing(null);
            return refused;
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null} busy={busy} message={t('confirm_delete_payment')}
        confirmLabel={t('delete')} cancelLabel={t('cancel')}
        onConfirm={confirmDelete} onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

function PaymentForm({ idPrefix, title, initial, onSave, onCancel }: {
  idPrefix: string;
  title: string;
  initial: PaymentFormValues;
  onSave: (values: PaymentFormValues) => Promise<string | null>;
  onCancel: () => void;
}) {
  const t = useTranslations('expenses_page');
  const [form, setForm] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<PaymentFormValues>) => setForm((f) => ({ ...f, ...patch }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = paymentFormProblem(form);
    if (problem) { setError(t(problem as any)); return; }
    setSaving(true);
    setError(null);
    const refused = await onSave(form);
    // Saved, the form is gone; refused, it keeps what was typed.
    if (refused) { setError(refused); setSaving(false); }
  }

  const field = (id: string, label: string, control: (id: string) => React.ReactNode) => (
    <div>
      <label htmlFor={`${idPrefix}-${id}`} style={formFieldLabelStyle}>{label}</label>
      {control(`${idPrefix}-${id}`)}
    </div>
  );

  return (
    <form onSubmit={submit} noValidate style={inlineEditorStyle}>
      <div style={inlineEditorTitleStyle}>{title}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
        {field('date', t('payment_date'), (id) => (
          <input id={id} type="date" value={form.payment_date} onChange={(e) => set({ payment_date: e.target.value })} style={formControlStyle} />
        ))}
        {field('amount', t('payment_amount'), (id) => (
          <input
            id={id} type="number" inputMode="decimal" min={0} step="0.01" value={form.amount} autoFocus
            onChange={(e) => set({ amount: e.target.value })} style={formControlStyle}
          />
        ))}
        {field('method', t('payment_method'), (id) => (
          <select id={id} value={form.payment_method} onChange={(e) => set({ payment_method: e.target.value })} style={formControlStyle}>
            {EXPENSE_PAYMENT_METHOD_VALUES.map((m) => <option key={m} value={m}>{t(`method_${m}` as any)}</option>)}
          </select>
        ))}
        {field('reference', t('payment_reference'), (id) => (
          <input id={id} value={form.reference} maxLength={255} onChange={(e) => set({ reference: e.target.value })} style={formControlStyle} />
        ))}
      </div>
      {error && <p role="alert" style={formErrorStyle}>{error}</p>}
      <div style={inlineActionsRowStyle}>
        <button type="button" onClick={onCancel} disabled={saving} style={secondaryBtnSmall}>{t('cancel')}</button>
        <button type="submit" disabled={saving} style={primaryBtnSmall()}>{saving ? t('saving') : t('save')}</button>
      </div>
    </form>
  );
}
