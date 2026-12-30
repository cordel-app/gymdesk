'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { primaryBtnSmall } from '@/components/ui';
import { bodyTextColor, errorTextColor, mutedTextColor, secondaryBtnSmall } from '@/components/formChrome';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import { Fact, textStyle } from '@/components/gyms/GymFinancialDataSecuritySection';

/**
 * #4860: Cordel → Gyms → [Gym] → Financial Data Security → MONEI tokens, the key that encrypts the
 * MONEI token and sequence id of the gym's saved cards. The API never sends a key: this shows its
 * version, generates the first one and rotates it.
 */
interface KeyStatus {
  /** Whether the deployment has the secret every gym's key depends on. */
  configured: boolean;
  key: { version: number; created_at: string; created_by: string | null } | null;
  cards: number;
  /** Cards saved before the gym had a key: a rotation encrypts them with it. */
  cards_pending: number;
}

export function GymPaymentTokenSecuritySection({ gymId }: { gymId: string }) {
  const t = useTranslations('gym_payment_token_security');
  const { apiFetch } = useApiClient();
  const fmt = useGymFormatSettings();
  const { toast } = useToast();
  const root = `/platform/gyms/${gymId}/payment-token-key`;

  const [status, setStatus] = useState<KeyStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<KeyStatus | null> => {
    try {
      const next = await apiFetch<KeyStatus>(root);
      setStatus(next);
      setLoadFailed(false);
      return next;
    } catch {
      setLoadFailed(true);
      return null;
    }
  }, [apiFetch, root]);

  useEffect(() => { void load(); }, [load]);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const next = await apiFetch<KeyStatus>(`${root}/generate`, { method: 'POST' });
      setStatus(next);
      toast(t('generated', { version: next.key?.version ?? 1 }), 'success');
    } catch {
      // As with a rotation: say what the server has now.
      const now = await load();
      if (!now) setError(t('error_unknown'));
      else if (now.key) setError(t('error_already_generated', { version: now.key.version }));
      else setError(t('error_not_generated'));
    } finally {
      setBusy(false);
    }
  }

  async function rotate() {
    if (!status?.key) return;
    const { version } = status.key;
    setBusy(true);
    setError(null);
    try {
      const next = await apiFetch<KeyStatus>(`${root}/rotate`, { method: 'POST', body: JSON.stringify({ version }) });
      setStatus(next);
      toast(t('rotated', { version: next.key?.version ?? version + 1 }), 'success');
    } catch {
      // A lost answer is not a failed rotation: say what the server has now.
      const now = await load();
      if (!now) setError(t('error_unknown'));
      else if (now.key && now.key.version !== version) setError(t('error_already_rotated', { version: now.key.version }));
      else setError(t('error_not_rotated'));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <div>
      <p style={{ ...textStyle, color: mutedTextColor }}>{t('intro')}</p>

      {!status && !loadFailed && <p style={{ ...textStyle, color: mutedTextColor }}>{t('loading')}</p>}
      {loadFailed && !busy && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '0 0 12px' }}>
          <span role="alert" style={{ fontSize: 13, color: errorTextColor }}>{t('error_load')}</span>
          <button onClick={() => { setError(null); void load(); }} style={secondaryBtnSmall}>{t('retry')}</button>
        </div>
      )}

      {status && (
        <>
          {!status.configured && <p role="alert" style={{ ...textStyle, color: errorTextColor }}>{t('not_configured')}</p>}
          {status.key ? (
            <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, margin: '0 0 14px' }}>
              <Fact label={t('version')} value={String(status.key.version)} />
              <Fact label={t('in_use_since')} value={formatGymDateTime(status.key.created_at, fmt)} />
              <Fact label={t('created_by')} value={status.key.created_by ?? '—'} />
              <Fact label={t('cards')} value={String(status.cards)} />
            </dl>
          ) : (
            <p style={{ ...textStyle, color: bodyTextColor }}>{t('no_key', { count: status.cards })}</p>
          )}
          {status.key && status.cards_pending > 0 && (
            <p style={{ ...textStyle, color: bodyTextColor }}>{t('cards_pending', { count: status.cards_pending })}</p>
          )}
        </>
      )}

      {error && <p role="alert" style={{ ...textStyle, color: errorTextColor }}>{error}</p>}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {status?.key && (
          <button onClick={() => { setError(null); setConfirming(true); }} disabled={busy || loadFailed || !status.configured} style={primaryBtnSmall()}>
            {busy ? t('rotating') : t('rotate')}
          </button>
        )}
        {status && !status.key && (
          <button onClick={() => { void generate(); }} disabled={busy || loadFailed || !status.configured} style={primaryBtnSmall()}>
            {busy ? t('generating') : t('generate')}
          </button>
        )}
        <ViewAuditLogButton entityType="gym_payment_token_key" entityId={gymId} scope="platform" size="small" />
      </div>

      <ConfirmDialog
        open={confirming}
        tone="primary"
        title={t('confirm_title')}
        message={t('confirm_message', { count: status?.cards ?? 0 })}
        confirmLabel={busy ? t('rotating') : t('rotate')}
        cancelLabel={t('cancel')}
        busy={busy}
        onConfirm={rotate}
        onCancel={() => { if (!busy) setConfirming(false); }}
      />
    </div>
  );
}
