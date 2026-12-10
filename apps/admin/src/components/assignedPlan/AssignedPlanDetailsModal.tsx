'use client';

import { useTranslations } from 'next-intl';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDate, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
import { BILLING_FREQUENCY_NAMESPACE, cadenceFrequencyLabel } from '@/lib/billingFrequency';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { overlayStyle, modalStyle } from '@/components/ui';
import { bodyTextColor, mutedTextColor, secondaryBtnStyle, secondaryTextColor, separatorColor } from '@/components/formChrome';
import { ItemOriginChip } from '@/components/ItemOriginChip';
import { itemOriginKey } from '@/lib/itemOrigin';
import type { AssignedPlanDetail } from './types';

function fmtDate(iso: string | null, s: GymFormatSettings) {
  return iso ? formatGymDate(iso, s) : null;
}

/** A stored calendar day (not an instant): never moved across a time zone. */
function fmtDay(iso: string | null, s: GymFormatSettings) {
  return iso ? formatGymDateOnly(iso, s) : null;
}

function fmtMoney(v: string | number | null) {
  return v != null ? `€${parseFloat(String(v)).toFixed(2)}` : null;
}

export function AssignedPlanDetailsModal({ detail, onClose }: {
  detail: AssignedPlanDetail;
  onClose: () => void;
}) {
  const t = useTranslations('assigned_plans_page');
  const tStatus = useTranslations('status');
  const gymFmt = useGymFormatSettings();
  const tFreq = useTranslations(BILLING_FREQUENCY_NAMESPACE);

  const field = (label: string, value: string | null | undefined) => (
    <div style={{ display: 'flex', gap: 12, padding: '10px 0', borderBottom: `1px solid ${separatorColor}` }}>
      <span style={{ width: 170, flexShrink: 0, fontSize: 13, color: mutedTextColor, fontWeight: 500 }}>{label}</span>
      <span style={{ fontSize: 13, color: bodyTextColor }}>{value || t('detail_unknown')}</span>
    </div>
  );

  const memberNames = detail.members.map((m) => m.name).join(', ') || detail.member_name;

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={{ ...modalStyle, width: 560 }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ margin: '0 0 4px' }}>{t('detail_title')}</h2>
        <p style={{ margin: '0 0 20px', color: secondaryTextColor, fontSize: 14 }}>{detail.plan_name ?? t('detail_unknown')}</p>

        {field(t('detail_source_plan'), detail.plan_name)}
        {field(t('detail_members'), memberNames)}
        {field(t('detail_status'), tStatus(detail.lifecycle_status as any))}
        {detail.purchased_at && field(t('label_purchase_date'), fmtDate(detail.purchased_at, gymFmt))}
        {field(t('label_start_date'), fmtDay(detail.starts_at, gymFmt))}
        {field(t('label_end_date'), detail.ends_at ? fmtDay(detail.ends_at, gymFmt) : detail.lifecycle_status === 'cancelled' ? '—' : t('open_ended'))}
        {detail.closed_at && field(t('label_closure_date'), fmtDate(detail.closed_at, gymFmt))}
        {field(t('detail_effective_price'), fmtMoney(detail.effective_price?.amount_incl_tax ?? detail.membership_fee))}
        {detail.billing_policy && field(
          t('label_billing_frequency'),
          cadenceFrequencyLabel(
            detail.billing_policy.recurring_billing_interval,
            detail.billing_policy.recurring_billing_unit,
            tFreq,
          ),
        )}
        <div style={{ display: 'flex', gap: 12, padding: '10px 0', borderBottom: `1px solid ${separatorColor}` }}>
          <span style={{ width: 170, flexShrink: 0, fontSize: 13, color: mutedTextColor, fontWeight: 500 }}>{t('origin_label')}</span>
          <ItemOriginChip label={t(itemOriginKey(detail.origin))} />
        </div>
        {detail.discount_reason && field(t('label_discount_reason'), detail.discount_reason)}

        <div style={{ marginTop: 20, paddingTop: 16, borderTop: `2px solid ${separatorColor}` }}>
          <p style={{ margin: '0 0 4px', fontSize: 12, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Audit</p>
          {field(t('detail_created_by'), detail.created_by)}
          {field(t('detail_created_at'), fmtDate(detail.created_at, gymFmt))}
          {field(t('detail_modified_by'), detail.modified_by)}
          {field(t('detail_modified_at'), detail.modified_at ? fmtDate(detail.modified_at, gymFmt) : null)}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}>
          <ViewAuditLogButton entityType="user_membership" entityId={detail.id} onNavigate={onClose} />
          <button onClick={onClose} style={secondaryBtnStyle}>{t('close')}</button>
        </div>
      </div>
    </div>
  );
}
