'use client';

/** #4886 — how an expense or a recurring one is to be paid: the payment method and the days to pay. */
import { useTranslations } from 'next-intl';
import { formControlStyle, formFieldLabelStyle } from '@/components/formChrome';
import { EXPENSE_MAX_TERMS, EXPENSE_PAYMENT_METHOD_VALUES } from './expenseModel';

interface Terms { payment_method: string; payment_terms_days: string }

export function PaymentTermsFields({ idPrefix, value, onChange }: {
  idPrefix: string;
  value: Terms;
  onChange: (patch: Partial<Terms>) => void;
}) {
  const t = useTranslations('expenses_page');
  return (
    <>
      <div>
        <label htmlFor={`${idPrefix}-method`} style={formFieldLabelStyle}>{t('payment_method')}</label>
        <select
          id={`${idPrefix}-method`} value={value.payment_method} style={formControlStyle}
          onChange={(e) => onChange({ payment_method: e.target.value })}
        >
          <option value="">—</option>
          {EXPENSE_PAYMENT_METHOD_VALUES.map((m) => <option key={m} value={m}>{t(`method_${m}` as any)}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-terms`} style={formFieldLabelStyle}>{t('payment_terms')}</label>
        <input
          id={`${idPrefix}-terms`} type="number" inputMode="numeric" min={0} max={EXPENSE_MAX_TERMS} step={1} value={value.payment_terms_days}
          onChange={(e) => onChange({ payment_terms_days: e.target.value })} style={formControlStyle}
        />
      </div>
    </>
  );
}
