'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { DataTable, type Column } from '@/components/DataTable';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { AssignmentTabs } from '@/components/AssignmentTabs';
import { cardTextLinkStyle, cardMutedTextStyle, formErrorStyle, secondaryBtnSmall } from '@/components/formChrome';
import { RelationMark } from '@/components/RelationMark';
import { filterAssignmentRows, type AssignmentRow, type Relation } from '@/lib/staffAssignments';

/**
 * #4840 — Members → Assigned Staff and Staff → Assigned Members: one table read from either side.
 * It only shows the assignments; each name opens the profile, and they are changed on the Member's.
 */
const VIEWS = {
  members: { path: '/members/assigned-staff', tab: 'assigned_staff', related: 'staff' },
  staff: { path: '/staff/assigned-members', tab: 'assigned_members', related: 'members' },
} as const;

export function AssignmentsView({ page }: { page: keyof typeof VIEWS }) {
  const view = VIEWS[page];
  const t = useTranslations('staff_assignments');
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { activeGym, loading: gymLoading } = useGym();
  const [rows, setRows] = useState<AssignmentRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const limited = activeGym?.staff_member_access === 'assigned';

  // With All Members the tab does not exist, so a saved address goes to the page it belongs to.
  useEffect(() => {
    if (!gymLoading && activeGym && !limited) router.replace(`/${locale}/${page}`);
  }, [gymLoading, activeGym?.id, limited]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!limited) return;
    let cancelled = false;
    setRows(null);
    setError(null);
    apiFetch<{ items: (AssignmentRow & Record<'staff' | 'members', Relation[]>)[] }>(view.path)
      .then((res) => {
        if (!cancelled) setRows(res.items.map((i) => ({ id: i.id, name: i.name, related: i[view.related] })));
      })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [activeGym?.id, limited, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  if (gymLoading || !limited) return null;

  const memberLink = (id: number) => `/${locale}/members?member=${id}`;
  const staffLink = (id: number) => `/${locale}/staff?staff=${id}`;
  const [rowLink, relatedLink] = page === 'members' ? [memberLink, staffLink] : [staffLink, memberLink];
  const columns: Column<AssignmentRow>[] = [
    {
      header: t(page === 'members' ? 'col_member' : 'col_staff'), width: '30%', mobile: 'name', title: (row) => row.name,
      render: (row) => <Link href={rowLink(row.id)} style={cardTextLinkStyle}>{row.name}</Link>,
    },
    {
      header: tNav(view.tab), mobile: 'keep',
      render: (row) => row.related.length === 0 ? <span style={cardMutedTextStyle}>{t('none')}</span> : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
          {row.related.map((r) => (
            <li key={r.id}>
              <Link href={relatedLink(r.id)} style={cardTextLinkStyle}>{r.name}</Link>
              <RelationMark relation={r} />
            </li>
          ))}
        </ul>
      ),
    },
  ];

  return (
    <div>
      <h1 style={{ margin: '0 0 16px' }}>{tNav(page)}</h1>
      <AssignmentTabs page={page} active={view.tab} />
      <FilterBar>
        <FilterField label={t('search')} htmlFor="assignments-search">
          <input
            id="assignments-search" type="search" value={query} placeholder={t('search_placeholder')}
            onChange={(e) => setQuery(e.target.value)} style={{ ...filterControlStyle, minWidth: 220 }}
          />
        </FilterField>
      </FilterBar>
      {error ? (
        <div>
          <div role="alert" style={formErrorStyle}>{error}</div>
          <button type="button" style={secondaryBtnSmall} onClick={() => setAttempt((n) => n + 1)}>{t('retry')}</button>
        </div>
      ) : (
        <DataTable
          columns={columns}
          rows={filterAssignmentRows(rows ?? [], query)}
          rowKey={(row) => row.id}
          loading={rows === null}
          loadingText={t('loading')}
          emptyText={t('empty')}
          themedCellText
        />
      )}
    </div>
  );
}
