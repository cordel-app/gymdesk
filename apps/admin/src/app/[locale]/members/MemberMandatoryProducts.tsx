'use client';

// #3681 — the family-wide **Mandatory Products** register at the foot of the Member card's
// Products tab: one row per Product the gym marked Mandatory in its own catalogue × every member
// of the family, with the member's coverage status. The same rows from any member of the family.
// Read-only: everything is `GET /members/:id/mandatory-products`'s; this component decides
// nothing (the reading is `mandatoryProductsView.ts`).

import React, { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { DataTable, type Column } from '@/components/DataTable';
import { StatusBadge } from '@/components/StatusBadge';
import { ContextMenu } from '@/components/ContextMenu';
import { MemberAvatar } from '@/components/MemberAvatar';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import { overlayStyle, modalStyle, btnStyle } from '@/components/ui';
import { formErrorStyle } from '@/components/formChrome';
import { useApiClient } from '@/lib/apiClient';
import { billingFrequencyLabel } from '@/lib/billingFrequency';
import { formatGymDateOnly } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { PRODUCT_SELECT_THUMBNAIL_SIZE } from './AddProductPurchase';
import {
  mandatoryPaymentPath, mandatoryPurchasePath, mandatoryRowKey, mandatorySourceKey, mandatoryStatusKey,
  mandatoryStatusTone, mandatoryExpiryIsOpenEnded, type MandatoryRegisterRow,
} from './mandatoryProductsView';

export function MemberMandatoryProducts({ memberId, reloadKey }: { memberId: number; reloadKey?: unknown }) {
  const t = useTranslations('members');
  const tFreq = useTranslations('billing_frequency');
  const locale = useLocale();
  const router = useRouter();
  const gymFmt = useGymFormatSettings();
  const { apiFetch } = useApiClient();
  const [rows, setRows] = useState<MandatoryRegisterRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [imageOf, setImageOf] = useState<MandatoryRegisterRow | null>(null);
  const [detail, setDetail] = useState<MandatoryRegisterRow | null>(null);

  useEffect(() => {
    let live = true;
    apiFetch<{ items: MandatoryRegisterRow[] }>(`/members/${memberId}/mandatory-products`)
      .then((r: { items: MandatoryRegisterRow[] }) => { if (live) { setRows(r.items); setError(null); } })
      .catch((e: any) => { if (live) { setRows([]); setError(e?.message ?? String(e)); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId, reloadKey]);

  const dash = '—';
  const date = (v: string | null) => (v ? formatGymDateOnly(v, gymFmt) : dash);
  const expiry = (r: MandatoryRegisterRow) =>
    r.expiry ? date(r.expiry) : (mandatoryExpiryIsOpenEnded(r) ? t('mandatory_open_ended') : dash);

  const columns: Column<MandatoryRegisterRow>[] = [
    {
      key: 'product',
      header: t('mandatory_col_product'),
      mobile: 'name',
      title: (r) => r.product.name,
      render: (r) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <button
            type="button"
            data-mandatory-thumbnail
            aria-label={r.product.name}
            onClick={(e) => { e.stopPropagation(); setImageOf(r); }}
            style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', flexShrink: 0 }}
          >
            <MemberAvatar name={r.product.name} imageUrl={r.product.image_thumbnail_url ?? r.product.image_url} size={PRODUCT_SELECT_THUMBNAIL_SIZE} />
          </button>
          <span style={{ fontWeight: 500, minWidth: 0 }}>{r.product.name}</span>
        </div>
      ),
    },
    {
      key: 'frequency',
      header: t('mandatory_col_frequency'),
      mobile: 'secondary',
      render: (r) => billingFrequencyLabel(r.product.billing_frequency, tFreq) ?? dash,
    },
    { key: 'member', header: t('mandatory_col_member'), mobile: 'secondary', render: (r) => r.member.name },
    { key: 'last_renewal', header: t('mandatory_col_last_renewal'), mobile: 'secondary', render: (r) => date(r.last_renewal) },
    { key: 'expiry', header: t('mandatory_col_expiry'), mobile: 'secondary', render: (r) => expiry(r) },
    {
      key: 'status',
      header: t('mandatory_col_status'),
      mobile: 'keep',
      render: (r) => <StatusBadge status={mandatoryStatusTone(r.status)} label={t(mandatoryStatusKey(r.status) as any)} />,
    },
    {
      key: 'actions',
      header: '',
      width: 48,
      mobile: 'actions',
      render: (r) => {
        const purchase = mandatoryPurchasePath(locale, r);
        const payment = mandatoryPaymentPath(locale, r);
        return (
          <ContextMenu
            items={[
              {
                label: t('mandatory_view_purchase'),
                disabled: purchase == null,
                title: purchase == null ? t('mandatory_no_purchase') : undefined,
                onClick: () => { if (purchase) router.push(purchase); },
              },
              {
                label: t('mandatory_view_payment'),
                disabled: payment == null,
                title: payment == null ? t('mandatory_no_payment') : undefined,
                onClick: () => { if (payment) router.push(payment); },
              },
              { kind: 'details' as const, label: t('action_details'), onClick: () => setDetail(r) },
            ]}
          />
        );
      },
    },
  ];

  return (
    <div data-mandatory-products>
      <ProfessionalServiceImageModal
        target={imageOf ? { name: imageOf.product.name, imageUrl: imageOf.product.image_url, description: null } : null}
        onClose={() => setImageOf(null)}
        closeLabel={t('close')}
        noImageLabel={t('purchase_exp_image_none')}
        noDescriptionLabel={t('purchase_exp_no_description')}
      />
      {error && <p role="alert" style={formErrorStyle}>{error}</p>}
      <DataTable
        columns={columns}
        rows={rows ?? []}
        rowKey={mandatoryRowKey}
        loading={rows == null}
        loadingText={t('loading')}
        emptyText={t('mandatory_empty')}
      />
      {detail && (
        <div style={overlayStyle} onClick={() => setDetail(null)}>
          <div role="dialog" aria-label={t('mandatory_details_title')} style={{ ...modalStyle, width: 520, maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ margin: '0 0 20px' }}>{t('mandatory_details_title')}</h2>
            <DetailField label={t('mandatory_col_product')} value={detail.product.name} />
            <DetailField label={t('mandatory_col_frequency')} value={billingFrequencyLabel(detail.product.billing_frequency, tFreq) ?? dash} />
            <DetailField label={t('mandatory_col_member')} value={detail.member.name} />
            <DetailField label={t('mandatory_col_status')} value={t(mandatoryStatusKey(detail.status) as any)} />
            <DetailField label={t('mandatory_col_last_renewal')} value={date(detail.last_renewal)} />
            <DetailField label={t('mandatory_col_expiry')} value={expiry(detail)} />
            <DetailField
              label={t('mandatory_label_sources')}
              value={detail.sources.length > 0 ? detail.sources.map((s) => t(mandatorySourceKey(s) as any)).join(', ') : dash}
            />
            <DetailField label={t('mandatory_label_purchase')} value={detail.purchase_id != null ? `#${detail.purchase_id}` : dash} />
            <DetailField label={t('mandatory_label_payment')} value={detail.billing_event_id != null ? `#${detail.billing_event_id}` : dash} />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}>
              <button type="button" onClick={() => setDetail(null)} style={btnStyle('#444')}>{t('close')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** One `Label  Value` line of the Details modal, the Nutrition Goals Details modal's own field. */
function DetailField({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', gap: 12, padding: '10px 0', borderBottom: '1px solid var(--card-border, #f5f5f5)' }}>
      <span style={{ width: 150, flexShrink: 0, fontSize: 13, color: 'var(--text-muted, #888)', fontWeight: 500 }}>{label}</span>
      <span style={{ fontSize: 13, color: 'var(--gd-text, #333)' }}>{value}</span>
    </div>
  );
}
