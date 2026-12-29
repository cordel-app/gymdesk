'use client';

/** #4833 stage 4 — the one form of a recurring expense: its header, its schedule and its lines. */
import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CardSectionHeader } from '@/components/CardSectionHeader';
import {
  formActionsRowStyle, formControlStyle, formErrorStyle, formFieldLabelStyle, formHelpTextStyle, secondaryBtnSmall,
} from '@/components/formChrome';
import { primaryBtnSmall } from '@/components/ui';
import { BILLING_FREQUENCY_NAMESPACE, billingFrequencyLabel } from '@/lib/billingFrequency';
import { ExpenseLinesEditor, expenseGridStyle, expenseWideStyle } from '../ExpenseLinesEditor';
import { SupplierSelect } from '../SupplierSelect';
import type { ExpenseCategory, ExpenseSupplier } from '../expenseModel';
import {
  RECURRING_FREQUENCY_UNIT, RECURRING_FREQUENCY_VALUES, RECURRING_MAX_INTERVAL, RECURRING_MAX_TERMS, patchSchedule, recurringFormProblem,
  type FormProblem, type RecurringFormValues,
} from './recurringExpenseModel';

export function RecurringExpenseForm({ idPrefix, initial, categories, suppliers, supplier = null, saving, error, onSave, onCancel }: {
  idPrefix: string;
  initial: RecurringFormValues;
  categories: readonly ExpenseCategory[];
  suppliers: readonly ExpenseSupplier[];
  /** The one the template already has. */
  supplier?: { id: number; name: string } | null;
  saving: boolean;
  /** What the last save was refused with. */
  error: string | null;
  onSave: (values: RecurringFormValues) => void;
  onCancel: () => void;
}) {
  const t = useTranslations('expenses_page');
  const tr = useTranslations('recurring_expenses_page');
  const tFreq = useTranslations(BILLING_FREQUENCY_NAMESPACE);
  const [form, setForm] = useState(initial);
  const [problem, setProblem] = useState<FormProblem | null>(null);

  const change = (next: RecurringFormValues) => { setProblem(null); setForm(next); };
  const set = (patch: Partial<RecurringFormValues>) => change({ ...form, ...patch });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const found = recurringFormProblem(form);
    setProblem(found);
    if (!found) onSave(form);
  }

  const field = (id: string, label: string, control: (id: string) => React.ReactNode, style?: React.CSSProperties) => (
    <div style={style}>
      <label htmlFor={`${idPrefix}-${id}`} style={formFieldLabelStyle}>{label}</label>
      {control(`${idPrefix}-${id}`)}
    </div>
  );
  const dateInput = (id: string, value: string, onChange: (value: string) => void, min?: string) => (
    <input id={id} type="date" value={value} min={min || undefined} onChange={(e) => onChange(e.target.value)} style={formControlStyle} />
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
          <SupplierSelect id={id} value={form.supplier_id} suppliers={suppliers} held={supplier} onChange={(supplier_id) => set({ supplier_id })} />
        ))}
        {field('notes', t('notes'), (id) => (
          <textarea
            id={id} rows={2} value={form.notes} maxLength={5000} onChange={(e) => set({ notes: e.target.value })}
            style={{ ...formControlStyle, resize: 'vertical', fontFamily: 'inherit' }}
          />
        ), expenseWideStyle)}
      </div>

      <div style={{ marginTop: 20 }}>
        <CardSectionHeader title={tr('section_schedule')} />
        <p style={{ ...formHelpTextStyle, margin: '0 0 10px' }}>{tr('help_schedule')}</p>
        <div style={expenseGridStyle}>
          {field('frequency', tr('label_frequency'), (id) => (
            <select id={id} value={form.frequency} onChange={(e) => change(patchSchedule(form, { frequency: e.target.value }))} style={formControlStyle}>
              {RECURRING_FREQUENCY_VALUES.map((f) => <option key={f} value={f}>{billingFrequencyLabel(RECURRING_FREQUENCY_UNIT[f], tFreq)}</option>)}
            </select>
          ))}
          {field('interval', tr('label_interval'), (id) => (
            <input
              id={id} type="number" inputMode="numeric" min={1} max={RECURRING_MAX_INTERVAL} step={1} value={form.interval_count}
              onChange={(e) => change(patchSchedule(form, { interval_count: e.target.value }))} style={formControlStyle}
            />
          ))}
          {field('start', tr('label_start_date'), (id) => dateInput(id, form.start_date, (v) => change(patchSchedule(form, { start_date: v }))))}
          {field('next', tr('next_occurrence'), (id) => dateInput(id, form.next_occurrence_date, (v) => set({ next_occurrence_date: v }), form.start_date))}
          {field('end', tr('end_date'), (id) => dateInput(id, form.end_date, (v) => set({ end_date: v }), form.start_date))}
          {field('terms', tr('payment_terms'), (id) => (
            <input
              id={id} type="number" inputMode="numeric" min={0} max={RECURRING_MAX_TERMS} step={1} value={form.payment_terms_days}
              onChange={(e) => set({ payment_terms_days: e.target.value })} style={formControlStyle}
            />
          ))}
        </div>
      </div>

      <ExpenseLinesEditor idPrefix={idPrefix} lines={form.lines} initial={initial.lines} categories={categories} onChange={(lines) => set({ lines })} />

      {(problem || error) && (
        <p role="alert" style={formErrorStyle}>
          {problem ? (problem.page === 'expenses_page' ? t(problem.key as any) : tr(problem.key as any, { max: RECURRING_MAX_INTERVAL, max_terms: RECURRING_MAX_TERMS })) : error}
        </p>
      )}
      <div style={formActionsRowStyle}>
        <button type="button" onClick={onCancel} disabled={saving} style={secondaryBtnSmall}>{t('cancel')}</button>
        <button type="submit" disabled={saving} style={primaryBtnSmall()}>{saving ? t('saving') : t('save')}</button>
      </div>
    </form>
  );
}
