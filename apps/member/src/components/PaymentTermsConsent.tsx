'use client';

// #4191 — the consent checkbox of the Members App payment authorisation modal,
// with the gym's Terms & Conditions as a link (lib/paymentTerms.ts decides). The
// two consent modals (My Products, the cart) render this rather than their own
// checkbox, so the link and the unavailable state cannot differ between them.
// #4426: one checkbox sentence; the statement above it says what is authorised.

import type { CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { memberTheme, noticeStyle } from '@/lib/memberChrome';

interface Props {
  termsUrl: string | null;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
  labelStyle: CSSProperties;
}

export default function PaymentTermsConsent({ termsUrl, checked, onChange, disabled, labelStyle }: Props) {
  const t = useTranslations('payment_consent');
  if (!termsUrl) {
    return (
      <p role="alert" style={{ ...noticeStyle('warning'), margin: '0 0 16px', fontSize: 13 }}>
        {t('terms_unavailable')}
      </p>
    );
  }
  return (
    <label style={labelStyle}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        style={{ marginRight: 8 }}
      />
      <span>
        {t.rich('checkbox', {
          terms: (chunks) => (
            <a
              href={termsUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: memberTheme.link, fontWeight: 600, textDecoration: 'underline' }}
            >
              {chunks}
            </a>
          ),
        })}
      </span>
    </label>
  );
}
