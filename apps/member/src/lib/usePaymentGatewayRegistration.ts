'use client';

// #4870 — **Register now**, the one way the Members App starts the registration
// with the payment gateway: the sign-in warning (#3512) and the Profile both
// call this. It asks the API for the existing zero-amount card verification
// (#788) and sends the member to the hosted payment page it answers. Nothing is
// charged and no gateway URL is spelled here.
import { useCallback, useEffect, useState } from 'react';
import { useApiClient } from '@/lib/apiClient';
import { PAYMENT_GATEWAY_REGISTER_PATH, registrationCheckoutUrl } from '@/lib/paymentGatewayWarning';

export function usePaymentGatewayRegistration() {
  const { apiFetch } = useApiClient();
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState(false);

  // Back from the hosted page can restore this page from the browser's memory as
  // it was left, i.e. busy: the member must be able to start again.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => { if (e.persisted) setRegistering(false); };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  const register = useCallback(async () => {
    if (registering) return;
    setRegistering(true);
    setRegisterError(false);
    try {
      const answer = await apiFetch<{ checkoutUrl: string }>(PAYMENT_GATEWAY_REGISTER_PATH, { method: 'POST' });
      const url = registrationCheckoutUrl(answer);
      if (!url) throw new Error('no checkout url');
      window.location.href = url;
    } catch {
      setRegisterError(true);
      setRegistering(false);
    }
  }, [apiFetch, registering]);

  return { register, registering, registerError };
}
