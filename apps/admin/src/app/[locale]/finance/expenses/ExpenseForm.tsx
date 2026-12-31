'use client';

/**
 * #4833 stage 2 — the one form of an expense, header and lines: the `+ Add expense` card and
 * `⋮ → Edit` render it. It shows no computed amount: the API answers with them once it is saved.
 */
import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  formActionsRowStyle, formControlStyle, formErrorStyle, formFieldLabelStyle, formHelpTextStyle, secondaryBtnSmall,
} from '@/components/formChrome';
import { primaryBtnSmall } from '@/components/ui';
import { ExpenseLinesEditor, expenseGridStyle, expenseWideStyle } from './ExpenseLinesEditor';
import { PaymentTermsFields } from './PaymentTermsFields';
import { SupplierSelect } from './SupplierSelect';
import {
  EXPENSE_MAX_TERMS, expenseFormProblem, patchExpense, supplierDefaults, type ExpenseCategory, type ExpenseFormValues, type ExpenseSupplier,
} from './expenseModel';

export function ExpenseForm({ idPrefix, initial, categories, suppliers, supplier = null, saving, error, onSave, onCancel }: {
  idPrefix: string;
  initial: ExpenseFormValues;
  categories: readonly ExpenseCategory[];
  suppliers: readonly ExpenseSupplier[];
  /** The one the expense already has. */
  supplier?: { id: number; name: string } | null;
  saving: boolean;
  /** What the last save was refused with. */
  error: string | null;
  onSave: (values: ExpenseFormValues) => void;
  onCancel: () => void;
}) {
  const t = useTranslations('expenses_page');
  const [form, setForm] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);

  const set = (patch: Partial<ExpenseFormValues>) => {
    setProblem(null);
    setForm((f) => patchExpense(f, patch));
  };

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const found = expenseFormProblem(form);
    setProblem(found);
    if (!found) onSave(form);
  }

  const field = (id: string, label: string, control: (id: string) => React.ReactNode, style?: React.CSSProperties) => (
    <div style={style}>
      <label htmlFor={`${idPrefix}-${id}`} style={formFieldLabelStyle}>{label}</label>
      {control(`${idPrefix}-${id}`)}
    </div>
  );

  return (
    <form onSubmit={submit} noValidate>
      <div style={expenseGridStyle}>
        {field('name', t('label_name'), (id) => (
          <input id={id} value={form.name} maxLength={255} autoFocus onChange={(e) => set({ name: e.target.value })} style={formControlStyle} />
        ))}
        {field('number', t('col_number'), (id) => (
          <input id={id} value={form.number} maxLength={100} onChange={(e) => set({ number: e.target.value })} style={formControlStyle} />
        ))}
        {field('supplier', t('col_supplier'), (id) => (
          <SupplierSelect
            id={id} value={form.supplier_id} suppliers={suppliers} held={supplier}
            onChange={(supplier_id) => set({ supplier_id, ...supplierDefaults(suppliers, supplier_id) })}
          />
        ))}
        {field('issue-date', t('label_issue_date'), (id) => (
          <input id={id} type="date" value={form.issue_date} onChange={(e) => set({ issue_date: e.target.value })} style={formControlStyle} />
        ))}
        <PaymentTermsFields idPrefix={idPrefix} value={form} onChange={set} />
        {field('due-date', t('col_due_date'), (id) => (
          <>
            <input id={id} type="date" value={form.due_date} onChange={(e) => set({ due_date: e.target.value })} style={formControlStyle} />
            {!form.due_date && form.payment_terms_days && <p style={{ ...formHelpTextStyle, margin: '4px 0 0' }}>{t('help_due_date')}</p>}
          </>
        ))}
        {field('notes', t('notes'), (id) => (
          <textarea
            id={id} rows={2} value={form.notes} maxLength={5000} onChange={(e) => set({ notes: e.target.value })}
            style={{ ...formControlStyle, resize: 'vertical', fontFamily: 'inherit' }}
          />
        ), expenseWideStyle)}
      </div>

      <ExpenseLinesEditor idPrefix={idPrefix} lines={form.lines} initial={initial.lines} categories={categories} onChange={(lines) => set({ lines })} />

      {(problem || error) && <p role="alert" style={formErrorStyle}>{problem ? t(problem as any, { max_terms: EXPENSE_MAX_TERMS }) : error}</p>}
      <div style={formActionsRowStyle}>
        <button type="button" onClick={onCancel} disabled={saving} style={secondaryBtnSmall}>{t('cancel')}</button>
        <button type="submit" disabled={saving} style={primaryBtnSmall()}>{saving ? t('saving') : t('save')}</button>
      </div>
    </form>
  );
}
