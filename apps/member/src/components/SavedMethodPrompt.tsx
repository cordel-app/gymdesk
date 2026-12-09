'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { MemberDialog } from '@/components/MemberDialog';
import { memberTheme, primaryButtonStyle, secondaryButtonStyle } from '@/lib/memberChrome';
import { paymentErrorPath } from '@/lib/paymentReturn';
import {
  savedMethodLabel, savedMethodPayBody, savedMethodOffer, savedPayNext,
  type SavedMethodAnswer, type SavedMethodOffer, type SavedPayOutcome,
} from '@/lib/savedPaymentMethod';

interface PendingPay {
  /** The Pay route (`POST`), the same one the hosted checkout calls. */
  path: string;
  /** The amount the Pay button's card already shows, formatted. */
  amountLabel: string;
  /** The existing hosted-checkout flow of this Pay button. */
  hosted: () => void;
  /** The body the hosted flow sends to `path`, if any (the cart's `expected_amount`). */
  body?: string | null;
  /**
   * What "Use another method" does once the saved method was tried and could not be used, when
   * the hosted flow no longer applies as it was (a cart that the attempt moved to awaiting
   * payment is re-read; its own Pay then offers the hosted checkout). Default: `hosted`.
   */
  afterFailedAttempt?: () => void;
  offer: SavedMethodOffer;
}

type PayRequest = Omit<PendingPay, 'offer'>;

/**
 * #4124 — before a Pay opens the hosted checkout, a member with a usable saved payment method is
 * asked whether to use it. `begin()` is called by the Pay button in place of its hosted flow:
 * with no saved method (or when the read fails) the hosted flow runs at once, unchanged.
 * `prompt` is the dialog to render. It decides nothing itself (`lib/savedPaymentMethod.ts`).
 */
export function useSavedMethodPay(): {
  begin: (pay: PayRequest) => Promise<void>;
  prompt: ReactNode;
} {
  const t = useTranslations('saved_method');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const [pending, setPending] = useState<PendingPay | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const begin = useCallback(async (pay: PayRequest) => {
    let offer: SavedMethodOffer | null = null;
    try {
      offer = savedMethodOffer(await apiFetch<SavedMethodAnswer>('/me/payment-method'));
    } catch { offer = null; }
    if (!offer) { pay.hosted(); return; }
    setFailed(false);
    setBusy(false);
    setPending({ ...pay, offer });
  }, [apiFetch]);

  const useOther = () => {
    const p = pending;
    setPending(null);
    if (failed && p?.afterFailedAttempt) p.afterFailedAttempt();
    else p?.hosted();
  };

  const useSaved = async () => {
    if (!pending || busy) return;
    setBusy(true);
    setFailed(false);
    let next;
    try {
      next = savedPayNext(await apiFetch<SavedPayOutcome>(pending.path, { method: 'POST', body: savedMethodPayBody(pending.body) }));
    } catch {
      next = { kind: 'use_other' as const };
    }
    if (next.kind === 'challenge') { window.location.href = next.url; return; }
    if (next.kind === 'success') { router.push(`/${locale}/payment/success`); return; }
    if (next.kind === 'failure') { router.push(paymentErrorPath(locale, null)); return; }
    setFailed(true);
    setBusy(false);
  };

  const method = pending ? savedMethodLabel(pending.offer) ?? t('generic_method') : '';
  const prompt = pending ? (
    <MemberDialog
      title={t('title')}
      labelledBy="saved-method-prompt-title"
      onClose={() => { if (!busy) setPending(null); }}
      actions={(
        <>
          <button type="button" style={{ ...secondaryButtonStyle, padding: '10px 16px', fontSize: 14 }} onClick={useOther} disabled={busy}>
            {t('use_other')}
          </button>
          {!failed && (
            <button type="button" style={{ ...primaryButtonStyle, padding: '10px 16px', fontSize: 14, opacity: busy ? 0.6 : 1 }} onClick={useSaved} disabled={busy}>
              {busy ? t('processing') : t('use_saved')}
            </button>
          )}
        </>
      )}
    >
      <p style={{ margin: 0, fontSize: 15, color: memberTheme.text }}>
        {t('body', { amount: pending.amountLabel, method })}
      </p>
      {failed && (
        <p role="alert" style={{ margin: '12px 0 0', fontSize: 14, color: memberTheme.statusError }}>
          {t('could_not_use')}
        </p>
      )}
    </MemberDialog>
  ) : null;

  return { begin, prompt };
}
