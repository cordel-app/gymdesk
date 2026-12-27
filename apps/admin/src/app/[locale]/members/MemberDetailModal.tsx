'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { overlayStyle, modalStyle } from '@/components/ui';
import {
  bodyTextColor, mutedTextColor, secondaryBtnStyle, secondaryTextColor, separatorColor,
} from '@/components/formChrome';
import { formatGymDateOnly } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';

interface MemberDetail {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  date_of_birth: string | null;
  gender: string | null;
  /** #4781: absent for a role that does not receive it, as the document is. */
  address?: string | null;
  emergency_contact: string | null;
  notes: string | null;
  /** #4786: absent for Front Desk. */
  health_notes?: string | null;
  nif_nie_passport?: string | null;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
}

export function MemberDetailModal({ memberId, memberName, onClose }: {
  memberId: number;
  memberName: string;
  onClose: () => void;
}) {
  const t = useTranslations('members');
  const { apiFetch } = useApiClient();
  const [detail, setDetail] = useState<MemberDetail | null>(null);
  const gymFmt = useGymFormatSettings();

  useEffect(() => {
    apiFetch<MemberDetail>(`/members/${memberId}`)
      .then(setDetail)
      .catch(() => {});
  }, [memberId]);

  // #4475: every colour is a Theme token, so the modal reads on a dark card too,
  // and rows carry no hairline of their own — the one divider is between Profile
  // and Audit.
  const field = (label: string, value: string | null | undefined) => (
    <div style={{ display: 'flex', gap: 12, padding: '6px 0' }}>
      <span style={{ width: 180, flexShrink: 0, fontSize: 13, color: secondaryTextColor, fontWeight: 500 }}>{label}</span>
      <span style={{ fontSize: 13, color: bodyTextColor, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{value || '—'}</span>
    </div>
  );
  const date = (value: string | null | undefined) => (value ? formatGymDateOnly(value, gymFmt) : null);

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={{ ...modalStyle, width: 540, maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ margin: '0 0 4px', color: bodyTextColor }}>{t('detail_title')}</h2>
        <p style={{ margin: '0 0 20px', color: secondaryTextColor, fontSize: 14 }}>{memberName}</p>

        {!detail ? (
          <p style={{ color: mutedTextColor, fontSize: 13 }}>{t('expanded_loading')}</p>
        ) : (
          <>
            <p style={sectionLabel}>{t('section_profile')}</p>
            {field(t('col_name'), detail.name)}
            {field(t('label_email'), detail.email)}
            {field(t('label_phone'), detail.phone)}
            {field(t('label_date_of_birth'), date(detail.date_of_birth))}
            {field(t('label_gender'), detail.gender)}
            {detail.address !== undefined && field(t('label_address'), detail.address)}
            {field(t('label_emergency_contact'), detail.emergency_contact)}
            {detail.nif_nie_passport !== undefined && field(t('label_document'), detail.nif_nie_passport)}
            {field(t('label_notes'), detail.notes)}
            {detail.health_notes !== undefined && field(t('label_health_notes'), detail.health_notes)}

            <div style={{ marginTop: 16, paddingTop: 16, borderTop: `1px solid ${separatorColor}` }}>
              <p style={sectionLabel}>{t('col_audit')}</p>
              {field(t('col_created_by'), detail.created_by)}
              {field(t('col_created_at'), date(detail.created_at))}
              {field(t('col_modified_by'), detail.modified_by)}
              {field(t('col_modified_at'), date(detail.modified_at))}
            </div>
          </>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}>
          {/* #642/#675: deep-link to the Audit Log filtered to this member by entity
              id — never by name, which is neither unique nor stable. */}
          <ViewAuditLogButton entityType="member" entityId={memberId} onNavigate={onClose} />
          <button onClick={onClose} style={secondaryBtnStyle}>{t('cancel')}</button>
        </div>
      </div>
    </div>
  );
}

const sectionLabel: React.CSSProperties = {
  margin: '0 0 4px',
  fontSize: 11,
  fontWeight: 700,
  color: mutedTextColor,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
};
