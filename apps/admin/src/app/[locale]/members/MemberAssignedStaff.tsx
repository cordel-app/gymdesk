'use client';

import React, { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { SectionEditButton } from '@/components/SectionEditButton';
import { RelationMark } from '@/components/RelationMark';
import { primaryBtnSmall } from '@/components/ui';
import {
  cardMutedTextStyle, cardTextLinkStyle, formCheckboxLabelStyle, formControlStyle, formErrorStyle, inlineActionsRowStyle, rowRemoveBtnStyle,
  secondaryBtnSmall, themedCheckboxStyle,
} from '@/components/formChrome';
import type { StaffOption } from '@/lib/staffMultiSelect';
import { assignableOptions, type Relation } from '@/lib/staffAssignments';
import type { MemberProfile } from './memberProfile';
import { profileValueStyle } from './MemberProfileLayout';

/**
 * #4840 — the Member's assigned staff, on the Profile and on the card's Assigned Staff tab, with its own editor (as the Health notes
 * have, #4786) because whoever opens the Member may assign. Removing and the Permanent mark are
 * for the roles that write Members. Each change is saved at once and answers the whole list.
 */
export function MemberAssignedStaff({ memberId, canWrite, stored, onSaved }: {
  memberId: number;
  /** Whether the role writes Members: it may also remove and mark Permanent. */
  canWrite: boolean;
  /** The row's own copy: when it changes (the Edit form was saved), the list is read again. */
  stored: MemberProfile['assigned_staff'];
  onSaved: (staff: NonNullable<MemberProfile['assigned_staff']>) => void;
}) {
  const t = useTranslations('staff_assignments');
  const locale = useLocale();
  const { apiFetch } = useApiClient();
  const selectId = useId();
  const url = `/members/${memberId}/assigned-staff`;
  const [relations, setRelations] = useState<Relation[] | null>(null);
  const [options, setOptions] = useState<StaffOption[]>([]);
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

  const storedKey = JSON.stringify(stored ?? []);
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ items: Relation[] }>(url)
      .then((res) => { if (!cancelled) { setRelations(res.items); setError(null); } })
      .catch((e) => { if (!cancelled) setError(message(e)); });
    return () => { cancelled = true; };
  }, [url, storedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  async function open() {
    setError(null);
    setChosen('');
    setEditing(true);
    try { setOptions(await apiFetch<StaffOption[]>('/members/assigned-staff-options')); } catch (e) { setError(message(e)); }
  }

  async function save(path: string, init: { method: string; body?: string }) {
    setBusy(true);
    setError(null);
    try {
      const { items } = await apiFetch<{ items: Relation[] }>(path, init);
      setRelations(items);
      setChosen('');
      onSaved(items.filter((r) => r.assigned).map(({ id, name, is_permanent }) => ({ id, name, is_permanent })));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const assign = (staffId: number, permanent: boolean) =>
    save(url, { method: 'POST', body: JSON.stringify({ staff_id: staffId, is_permanent: permanent }) });
  const setPermanent = (r: Relation, permanent: boolean) => (r.assigned
    ? save(`${url}/${r.id}`, { method: 'PUT', body: JSON.stringify({ is_permanent: permanent }) })
    // Only their sessions hold it: Permanent makes it an assignment.
    : assign(r.id, true));

  const list = relations ?? [];
  const offered = assignableOptions(options, list);
  return (
    <div data-testid="member-assigned-staff">
      {list.length === 0 ? <p style={profileValueStyle}>{relations ? '—' : '…'}</p> : (
        <ul style={{ ...profileValueStyle, listStyle: 'none', margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {list.map((r) => (
            <li key={r.id} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span><Link href={`/${locale}/staff?staff=${r.id}`} style={cardTextLinkStyle}>{r.name}</Link>{!(editing && canWrite && r.is_permanent) && <RelationMark relation={r} />}</span>
              {editing && canWrite && (
                <label style={formCheckboxLabelStyle}>
                  <input
                    type="checkbox" style={themedCheckboxStyle} checked={r.is_permanent} disabled={busy}
                    aria-label={t('permanent_for', { name: r.name })} onChange={(e) => setPermanent(r, e.target.checked)}
                  />
                  {t('permanent')}
                </label>
              )}
              {editing && canWrite && r.assigned && (
                <button
                  type="button" style={rowRemoveBtnStyle} disabled={busy} aria-label={t('remove', { name: r.name })}
                  title={t('remove', { name: r.name })} onClick={() => save(`${url}/${r.id}`, { method: 'DELETE' })}
                >✕</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" style={formErrorStyle}>{error}</p>}
      {!editing ? <SectionEditButton label={t('edit')} onClick={open} /> : (
        <>
          <label htmlFor={selectId} style={{ ...cardMutedTextStyle, display: 'block', margin: '8px 0 4px' }}>{t('add_label')}</label>
          <select id={selectId} style={formControlStyle} value={chosen} disabled={busy} onChange={(e) => setChosen(e.target.value)}>
            <option value="">{t(offered.length > 0 ? 'add_placeholder' : 'add_none')}</option>
            {offered.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <div style={inlineActionsRowStyle}>
            <button type="button" style={primaryBtnSmall()} disabled={busy || !chosen} onClick={() => assign(Number(chosen), false)}>{t('add')}</button>
            <button type="button" style={secondaryBtnSmall} disabled={busy} onClick={() => { setEditing(false); setError(null); }}>{t('done')}</button>
          </div>
        </>
      )}
    </div>
  );
}
