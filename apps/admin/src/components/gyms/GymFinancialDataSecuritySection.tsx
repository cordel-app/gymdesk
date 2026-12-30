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

/**
 * #4828 stage 5, #4858: Cordel → Gyms → [Gym] → Financial Data Security, the key that encrypts the IBANs
 * of the gym's suppliers. The API never sends a key: this shows its version, generates
 * the first one of a gym that has none, and rotates it.
 */
interface KeyStatus {
  /** Whether the deployment has the secret every gym's key depends on. */
  configured: boolean;
  key: { version: number; created_at: string; created_by: string | null } | null;
  accounts: number;
}

export function GymFinancialDataSecuritySection({ gymId }: { gymId: string }) {
  const t = useTranslations('gym_financial_security');
  const { apiFetch } = useApiClient();
  const fmt = useGymFormatSettings();
  const { toast } = useToast();
  const root = `/platform/gyms/${gymId}/financial-data-key`;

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
              <Fact label={t('accounts')} value={String(status.accounts)} />
            </dl>
          ) : (
            <p style={{ ...textStyle, color: bodyTextColor }}>{t('no_key')}</p>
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
        <ViewAuditLogButton entityType="gym_encryption_key" entityId={gymId} scope="platform" size="small" />
      </div>

      <ConfirmDialog
        open={confirming}
        tone="primary"
        title={t('confirm_title')}
        message={t('confirm_message', { count: status?.accounts ?? 0 })}
        confirmLabel={busy ? t('rotating') : t('rotate')}
        cancelLabel={t('cancel')}
        busy={busy}
        onConfirm={rotate}
        onCancel={() => { if (!busy) setConfirming(false); }}
      />
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt style={{ fontSize: 11, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</dt>
      <dd style={{ margin: '2px 0 0', fontSize: 14, color: bodyTextColor, overflowWrap: 'anywhere' }}>{value}</dd>
    </div>
  );
}

const textStyle: React.CSSProperties = { fontSize: 13, lineHeight: 1.5, margin: '0 0 12px' };
