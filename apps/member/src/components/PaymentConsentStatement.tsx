'use client';

// #4426 — the title and the statement of the Members App payment authorisation
// modal. Both consent modals (My Products, the cart) render this rather than
// their own wording, so the two cannot drift. It states the amount of the
// payment being authorised now, then — separately and generally — that the gym
// may charge the recurring services the member has contracted, each on its own
// terms, amounts and cadence. It never states a cadence: the current payment's
// amount is not a recurring charge just because the member holds a plan.

import type { CSSProperties } from 'react';
import { useTranslations } from 'next-intl';

interface Props {
  gymName: string | null;
  /** The amount of the payment being authorised now, already formatted (`paymentConsentAmount()`). */
  amount: string;
  titleStyle: CSSProperties;
  bodyStyle: CSSProperties;
}

export default function PaymentConsentStatement({ gymName, amount, titleStyle, bodyStyle }: Props) {
  const t = useTranslations('payment_consent');
  return (
    <>
      <h2 style={titleStyle}>{t('title')}</h2>
      <p style={bodyStyle}>
        {t.rich('body', {
          gymName: gymName ?? '—',
          amount,
          b: (chunks) => <strong>{chunks}</strong>,
        })}
      </p>
    </>
  );
}
