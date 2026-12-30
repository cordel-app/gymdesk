'use client';

// #4865 — under a failed confirmation's error line: the step that failed, why when it is known, and
// the request id that finds the server's log line. A code with no wording is left out.

import React from 'react';
import { useTranslations } from 'next-intl';
import { cardHintStyle } from './formChrome';
import type { ConfirmationDiagnostic } from '@/lib/confirmationDiagnostic';

export function ConfirmationErrorDetail({ diagnostic }: { diagnostic: ConfirmationDiagnostic }) {
  const t = useTranslations('members');
  const worded = (key: string) => (t.has(key as any) ? t(key as any) : null);
  const step = diagnostic.stage && worded(`confirm_stage_${diagnostic.stage}`);
  const reason = diagnostic.reason && worded(`confirm_reason_${diagnostic.reason}`);
  if (!step && !reason && !diagnostic.requestId) return null;
  return (
    <div data-confirmation-error-detail style={{ flexShrink: 0, marginTop: 4 }}>
      {(step || reason) && (
        <p style={{ ...cardHintStyle, margin: 0 }}>
          {[step && t('confirm_failed_step', { step }), reason].filter(Boolean).join(' ')}
        </p>
      )}
      {diagnostic.requestId && (
        <p style={{ ...cardHintStyle, margin: '2px 0 0', overflowWrap: 'anywhere', userSelect: 'text' }}>
          {t('confirm_request_id', { id: diagnostic.requestId })}
        </p>
      )}
    </div>
  );
}
