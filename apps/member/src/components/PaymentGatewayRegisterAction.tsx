'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { noticeStyle, primaryButtonStyle } from '@/lib/memberChrome';
import {
  PAYMENT_GATEWAY_STATUS_PATH,
  shouldShowGatewayWarning,
  type PaymentGatewayStatus,
} from '@/lib/paymentGatewayWarning';
import { usePaymentGatewayRegistration } from '@/lib/usePaymentGatewayRegistration';

/**
 * #4870 — the Profile's **Register now**, under the Default Payment Method. It
 * is there exactly when the sign-in warning is owed (the API's
 * `registration_required`) and starts the same registration. The status is read
 * whenever the Profile is shown, so the button is gone once a token is stored.
 */
export function PaymentGatewayRegisterAction() {
  const t = useTranslations('payment_gateway');
  const { apiFetch } = useApiClient();
  const { register, registering, registerError } = usePaymentGatewayRegistration();
  const [required, setRequired] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const read = () => {
      apiFetch<PaymentGatewayStatus>(PAYMENT_GATEWAY_STATUS_PATH)
        .then((status) => { if (!cancelled) setRequired(shouldShowGatewayWarning(status)); })
        // A failed read offers nothing, as the warning does.
        .catch(() => {});
    };
    read();
    // A page restored from the browser's memory does not mount again.
    const onPageShow = (e: PageTransitionEvent) => { if (e.persisted) read(); };
    window.addEventListener('pageshow', onPageShow);
    return () => { cancelled = true; window.removeEventListener('pageshow', onPageShow); };
  }, [apiFetch]);

  if (!required) return null;

  return (
    <div style={styles.wrap}>
      <button
        type="button"
        style={{ ...primaryButtonStyle, ...styles.button, opacity: registering ? 0.6 : 1 }}
        disabled={registering}
        onClick={register}
      >
        {registering ? t('registering') : t('register_now')}
      </button>
      {registerError && <div role="alert" style={noticeStyle('error')}>{t('register_error')}</div>}
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 10, marginTop: 10 },
  button: { padding: '10px 14px', fontSize: 14, fontWeight: 600, fontFamily: 'inherit' },
};
