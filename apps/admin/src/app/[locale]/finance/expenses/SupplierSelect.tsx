'use client';

import { useTranslations } from 'next-intl';
import { formControlStyle } from '@/components/formChrome';
import { supplierOptions, type ExpenseSupplier } from './expenseModel';

/** #4833 — the optional supplier of an expense or of a recurring one. */
export function SupplierSelect({ id, value, suppliers, held, onChange }: {
  id: string;
  value: string;
  suppliers: readonly ExpenseSupplier[];
  held: { id: number; name: string } | null;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('expenses_page');
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} style={formControlStyle}>
      <option value="">{t('no_supplier')}</option>
      {supplierOptions(suppliers, held).map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
    </select>
  );
}
