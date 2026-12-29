'use client';

/**
 * #4833 stage 2 — the one form of an expense, header and lines: the `+ Add expense` card and
 * `⋮ → Edit` render it. It shows no computed amount: the API answers with them once it is saved.
 */
import React, { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  dashedAddBtnStyle, formActionsRowStyle, formControlStyle, formErrorStyle, formFieldLabelStyle, formHelpTextStyle,
  innerCardStyle, rowRemoveBtnStyle, secondaryBtnSmall,
} from '@/components/formChrome';
import { CardSectionHeader } from '@/components/CardSectionHeader';
import { primaryBtnSmall } from '@/components/ui';
import {
  categoryOptions, emptyExpenseLine, expenseFormProblem,
  type ExpenseCategory, type ExpenseFormValues, type ExpenseLineForm,
} from './expenseModel';

const gridStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 };
const wideStyle: React.CSSProperties = { gridColumn: '1 / -1' };

export function ExpenseForm({ idPrefix, initial, categories, saving, error, onSave, onCancel }: {
  idPrefix: string;
  initial: ExpenseFormValues;
  categories: readonly ExpenseCategory[];
  saving: boolean;
  /** What the last save was refused with. */
  error: string | null;
  onSave: (values: ExpenseFormValues) => void;
  onCancel: () => void;
}) {
  const t = useTranslations('expenses_page');
  const [form, setForm] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const added = useRef(0);

  const set = (patch: Partial<ExpenseFormValues>) => {
    setProblem(null);
    setForm((f) => ({ ...f, ...patch }));
  };
  const setLine = (key: string, patch: Partial<ExpenseLineForm>) =>
    set({ lines: form.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) });
  /** The category the line was opened with, which it may keep once inactive. */
  const heldCategory = (line: ExpenseLineForm) => {
    const held = line.id === undefined ? '' : initial.lines.find((l) => l.id === line.id)?.category_id;
    return held ? Number(held) : null;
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
  const numberField = (line: ExpenseLineForm, key: 'quantity' | 'unit_price' | 'discount_percent' | 'tax_rate' | 'deductible_tax_rate',
    label: string, step: string, max?: number) => field(`${line.key}-${key}`, label, (id) => (
      <input
        id={id} type="number" inputMode="decimal" min={0} max={max} step={step} value={line[key]}
        onChange={(e) => setLine(line.key, { [key]: e.target.value })} style={formControlStyle}
      />
    ));

  return (
    <form onSubmit={submit} noValidate>
      <div style={gridStyle}>
        {field('name', t('label_name'), (id) => (
          <input id={id} value={form.name} maxLength={255} autoFocus onChange={(e) => set({ name: e.target.value })} style={formControlStyle} />
        ))}
        {field('number', t('col_number'), (id) => (
          <input id={id} value={form.number} maxLength={100} onChange={(e) => set({ number: e.target.value })} style={formControlStyle} />
        ))}
        {field('issue-date', t('label_issue_date'), (id) => (
          <input id={id} type="date" value={form.issue_date} onChange={(e) => set({ issue_date: e.target.value })} style={formControlStyle} />
        ))}
        {field('due-date', t('col_due_date'), (id) => (
          <input id={id} type="date" value={form.due_date} onChange={(e) => set({ due_date: e.target.value })} style={formControlStyle} />
        ))}
        {field('notes', t('notes'), (id) => (
          <textarea
            id={id} rows={2} value={form.notes} maxLength={5000} onChange={(e) => set({ notes: e.target.value })}
            style={{ ...formControlStyle, resize: 'vertical', fontFamily: 'inherit' }}
          />
        ), wideStyle)}
      </div>

      <div style={{ marginTop: 20 }}>
        <CardSectionHeader title={t('section_lines')} />
        <p style={{ ...formHelpTextStyle, margin: '0 0 10px' }}>{t('help_deductible')}</p>
        {form.lines.map((line, index) => (
          <div key={line.key} role="group" aria-label={t('line_n', { n: index + 1 })} style={innerCardStyle}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
              <div style={{ ...gridStyle, flex: 1, minWidth: 0 }}>
                {field(`${line.key}-description`, t('label_description'), (id) => (
                  <input
                    id={id} value={line.description} maxLength={500}
                    onChange={(e) => setLine(line.key, { description: e.target.value })} style={formControlStyle}
                  />
                ), wideStyle)}
                {field(`${line.key}-category`, t('col_category'), (id) => (
                  <select id={id} value={line.category_id} onChange={(e) => setLine(line.key, { category_id: e.target.value })} style={formControlStyle}>
                    <option value="">{t('no_category')}</option>
                    {categoryOptions(categories, heldCategory(line)).map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
                  </select>
                ))}
                {numberField(line, 'quantity', t('label_quantity'), '0.001')}
                {numberField(line, 'unit_price', t('label_unit_price'), '0.0001')}
                {numberField(line, 'discount_percent', t('label_discount'), '0.01', 100)}
                {numberField(line, 'tax_rate', t('label_tax_rate'), '0.01', 100)}
                {numberField(line, 'deductible_tax_rate', t('label_deductible_rate'), '0.01', 100)}
              </div>
              {form.lines.length > 1 && (
                <button
                  type="button" style={rowRemoveBtnStyle} aria-label={t('remove_line', { n: index + 1 })} title={t('remove_line', { n: index + 1 })}
                  onClick={() => set({ lines: form.lines.filter((l) => l.key !== line.key) })}
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        ))}
        <button
          type="button" style={dashedAddBtnStyle}
          onClick={() => set({ lines: [...form.lines, emptyExpenseLine(`new-${++added.current}`)] })}
        >
          {t('add_line')}
        </button>
      </div>

      {(problem || error) && <p role="alert" style={formErrorStyle}>{problem ? t(problem as any) : error}</p>}
      <div style={formActionsRowStyle}>
        <button type="button" onClick={onCancel} disabled={saving} style={secondaryBtnSmall}>{t('cancel')}</button>
        <button type="submit" disabled={saving} style={primaryBtnSmall()}>{saving ? t('saving') : t('save')}</button>
      </div>
    </form>
  );
}
