'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useToast } from '@/components/Toast';
import { DataTable, Column } from '@/components/DataTable';
import { CrudModal, FormLabel, FormInput } from '@/components/CrudModal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { btnStyle, dangerBtnSmall } from '@/components/ui';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDate } from '@/lib/gymFormat';

interface Superadmin {
  id: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  created_at: string | null;
}

interface GrantResponse {
  status: 'granted' | 'invited' | 'already_granted';
  user?: Superadmin;
  email?: string;
}

export default function SystemUsersPage() {
  const t = useTranslations('system_users');
  const fmt = useGymFormatSettings();
  const router = useRouter();
  const locale = useLocale();
  const { apiFetch } = useApiClient();
  const { isSuperadmin, loading: gymLoading } = useGym();
  const { toast } = useToast();

  const [rows, setRows] = useState<Superadmin[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<Superadmin | null>(null);
  // #3932: the Name filter, debounced into the query the list reads.
  const [nameInput, setNameInput] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setNameQuery(nameInput.trim()), 300);
    return () => clearTimeout(id);
  }, [nameInput]);

  useEffect(() => {
    if (!gymLoading && !isSuperadmin) {
      router.replace(`/${locale}`);
    }
  }, [gymLoading, isSuperadmin]);

  async function load() {
    setLoading(true);
    try {
      const qs = nameQuery ? `?${new URLSearchParams({ q: nameQuery })}` : '';
      setRows(await apiFetch<Superadmin[]>(`/platform/superadmins${qs}`));
    } catch (err: any) {
      setRows([]);
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { if (!gymLoading && isSuperadmin) load(); }, [gymLoading, isSuperadmin, nameQuery]);

  async function grant() {
    if (!email.trim()) { setError(t('error_email_required')); return; }
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch<GrantResponse>('/platform/superadmins', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      });
      setModalOpen(false);
      setEmail('');
      if (res.status === 'invited') toast(t('invited', { email: res.email ?? email }), 'success');
      else if (res.status === 'already_granted') toast(t('already_granted'), 'success');
      else toast(t('granted'), 'success');
      load();
    } catch (err: any) {
      setError(err.message ?? t('error_generic'));
    } finally {
      setSaving(false);
    }
  }

  async function handleRevoke() {
    if (!revoking) return;
    try {
      await apiFetch(`/platform/superadmins/${revoking.id}`, { method: 'DELETE' });
      setRevoking(null);
      toast(t('revoked'), 'success');
      load();
    } catch (err: any) {
      setRevoking(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  if (gymLoading || !isSuperadmin) return null;

  const columns: Column<Superadmin>[] = [
    {
      header: t('col_name'),
      mobile: 'name',
      title: (r) => [r.first_name, r.last_name].filter(Boolean).join(' ') || undefined,
      render: (r) => [r.first_name, r.last_name].filter(Boolean).join(' ') || '—',
    },
    { header: t('col_email'), mobile: 'secondary', render: (r) => r.email ?? '—' },
    {
      header: t('col_created'),
      width: 140,
      mobile: 'secondary',
      render: (r) => (r.created_at ? formatGymDate(r.created_at, fmt) : '—'),
    },
    {
      header: t('col_actions'),
      width: 140,
      mobile: 'actions',
      render: (r) => (
        <button onClick={() => setRevoking(r)} style={dangerBtnSmall()}>{t('revoke')}</button>
      ),
    },
  ];

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <button onClick={() => { setEmail(''); setError(null); setModalOpen(true); }} style={btnStyle()}>
          {t('add')}
        </button>
      </div>

      {/* #3932: the Nutrition Plan Templates filter bar. Users had no filters,
          so it gains a Name search, matched by the API on name and email. */}
      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="users-search">
          <input
            id="users-search"
            type="search"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder={t('filter_name')}
            style={filterControlStyle}
          />
        </FilterField>
      </FilterBar>

      <DataTable
        referenceHeader
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={loading}
        loadingText={t('loading')}
        emptyText={t('empty')}
      />

      <CrudModal
        open={modalOpen}
        title={t('modal_grant')}
        error={error}
        saving={saving}
        cancelLabel={t('cancel')}
        saveLabel={saving ? t('saving') : t('grant')}
        onCancel={() => { setModalOpen(false); setEmail(''); setError(null); }}
        onSave={grant}
      >
        <FormLabel>{t('label_email')}</FormLabel>
        <FormInput
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="name@example.com"
          autoFocus
        />
        <p style={{ margin: '10px 0 0', fontSize: 12, color: '#666' }}>{t('grant_hint')}</p>
      </CrudModal>

      <ConfirmDialog
        open={revoking !== null}
        message={t('confirm_revoke', { email: revoking?.email ?? '' })}
        confirmLabel={t('revoke')}
        cancelLabel={t('cancel')}
        onConfirm={handleRevoke}
        onCancel={() => setRevoking(null)}
      />
    </div>
  );
}
