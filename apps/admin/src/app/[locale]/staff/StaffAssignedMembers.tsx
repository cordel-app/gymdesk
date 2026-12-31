'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useNavPageTabs } from '@/components/NavPageTabs';
import { RelationMark } from '@/components/RelationMark';
import { cardMutedTextStyle, cardTextLinkStyle, formErrorStyle } from '@/components/formChrome';
import type { Relation } from '@/lib/staffAssignments';

/**
 * #4840 — the Members assigned to a staff member, on their expanded card. Shown exactly when the
 * page's Assigned Members tab is, and only for someone who can be assigned or still is. Read-only:
 * assignments are changed on the Member's card, which each name opens.
 */
export function StaffAssignedMembers({ staffId, labelStyle }: { staffId: number; labelStyle: React.CSSProperties }) {
  const t = useTranslations('staff_assignments');
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const { apiFetch } = useApiClient();
  const shown = useNavPageTabs('staff').some((tab) => tab.id === 'assigned_members');
  /** `null` while loading; `undefined` for a staff member no Member can be assigned to. */
  const [members, setMembers] = useState<Relation[] | null | undefined>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!shown) return;
    let cancelled = false;
    setMembers(null);
    setError(null);
    apiFetch<{ items: { members: Relation[] }[] }>(`/staff/assigned-members?staff_id=${staffId}`)
      .then((res) => { if (!cancelled) setMembers(res.items[0]?.members); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [staffId, shown]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!shown || members === undefined) return null;
  return (
    <div data-testid="staff-assigned-members">
      <p style={labelStyle}>{tNav('assigned_members')}</p>
      {error ? <p role="alert" style={formErrorStyle}>{error}</p> : !members?.length ? (
        <p style={{ ...cardMutedTextStyle, margin: 0 }}>{t(members ? 'none' : 'loading')}</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
          {members.map((m) => (
            <li key={m.id}>
              <Link href={`/${locale}/members?member=${m.id}`} style={cardTextLinkStyle}>{m.name}</Link>
              <RelationMark relation={m} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
