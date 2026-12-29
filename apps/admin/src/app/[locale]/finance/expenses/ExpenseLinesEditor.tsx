'use client';

/** #4833 — the lines of an expense or of a recurring one, as both forms edit them. It shows no computed amount. */
import React, { useRef } from 'react';
import { useTranslations } from 'next-intl';
import {
  dashedAddBtnStyle, formControlStyle, formFieldLabelStyle, formHelpTextStyle, innerCardStyle, rowRemoveBtnStyle,
} from '@/components/formChrome';
import { CardSectionHeader } from '@/components/CardSectionHeader';
import { categoryOptions, emptyExpenseLine, type ExpenseCategory, type ExpenseLineForm } from './expenseModel';

export const expenseGridStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 };
export const expenseWideStyle: React.CSSProperties = { gridColumn: '1 / -1' };

export function ExpenseLinesEditor({ idPrefix, lines, initial, categories, onChange }: {
  idPrefix: string;
  lines: readonly ExpenseLineForm[];
  /** The lines the form was opened with. */
  initial: readonly ExpenseLineForm[];
  categories: readonly ExpenseCategory[];
  onChange: (lines: ExpenseLineForm[]) => void;
}) {
  const t = useTranslations('expenses_page');
  const added = useRef(0);

  const setLine = (key: string, patch: Partial<ExpenseLineForm>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  /** The category the line was opened with, which it may keep once inactive. */
  const heldCategory = (line: ExpenseLineForm) => {
    const held = line.id === undefined ? '' : initial.find((l) => l.id === line.id)?.category_id;
    return held ? Number(held) : null;
  };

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
    <div style={{ marginTop: 20 }}>
      <CardSectionHeader title={t('section_lines')} />
      <p style={{ ...formHelpTextStyle, margin: '0 0 10px' }}>{t('help_deductible')}</p>
      {lines.map((line, index) => (
        <div key={line.key} role="group" aria-label={t('line_n', { n: index + 1 })} style={innerCardStyle}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <div style={{ ...expenseGridStyle, flex: 1, minWidth: 0 }}>
              {field(`${line.key}-description`, t('label_description'), (id) => (
                <input
                  id={id} value={line.description} maxLength={500}
                  onChange={(e) => setLine(line.key, { description: e.target.value })} style={formControlStyle}
                />
              ), expenseWideStyle)}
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
            {lines.length > 1 && (
              <button
                type="button" style={rowRemoveBtnStyle} aria-label={t('remove_line', { n: index + 1 })} title={t('remove_line', { n: index + 1 })}
                onClick={() => onChange(lines.filter((l) => l.key !== line.key))}
              >
                ✕
              </button>
            )}
          </div>
        </div>
      ))}
      <button
        type="button" style={dashedAddBtnStyle}
        onClick={() => onChange([...lines, emptyExpenseLine(`new-${++added.current}`)])}
      >
        {t('add_line')}
      </button>
    </div>
  );
}
