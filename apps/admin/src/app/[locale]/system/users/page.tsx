'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useToast } from '@/components/Toast';
import { DataTable, Column } from '@/components/DataTable';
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
  ];

  return (
    <div>
      <h1 style={{ margin: '0 0 24px' }}>{t('title')}</h1>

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
    </div>
  );
}
