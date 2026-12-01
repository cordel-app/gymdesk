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
import { CrudModal } from '@/components/CrudModal';
import {
  DetailsModalField as ModalField, DetailsModalSection as ModalSection, detailsModalDividerStyle, detailsModalGridStyle,
} from '@/components/DetailsModalFields';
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
      <CrudModal
        open={detail !== null}
        title={t('mandatory_details_title')}
        error={null}
        saving={false}
        hideSave
        cancelLabel={t('close')}
        saveLabel=""
        onCancel={() => setDetail(null)}
        onSave={() => setDetail(null)}
      >
        {detail && <MandatoryProductFacts row={detail} />}
      </CrudModal>
    </div>
  );
}

/**
 * #3696 — the Details modal's body, in the Product Details modal's structure
 * (`DetailsModalFields`, #3300): uppercase section titles, label-above-value fields in its
 * two-column grid, a hairline between sections. The values are the register row's own,
 * formatted exactly as the table beside it formats them.
 */
function MandatoryProductFacts({ row }: { row: MandatoryRegisterRow }) {
  const t = useTranslations('members');
  const tFreq = useTranslations('billing_frequency');
  const gymFmt = useGymFormatSettings();
  const dash = '—';
  const date = (v: string | null) => (v ? formatGymDateOnly(v, gymFmt) : dash);
  const expiry = row.expiry ? date(row.expiry) : (row.status === 'active' ? t('mandatory_open_ended') : dash);
  return (
    <div data-mandatory-details style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <ModalSection title={t('mandatory_details_section_general')} />
      <ModalField label={t('mandatory_col_product')} value={row.product.name} />
      <div style={detailsModalGridStyle}>
        <ModalField label={t('mandatory_col_frequency')} value={billingFrequencyLabel(row.product.billing_frequency, tFreq) ?? dash} />
        <ModalField label={t('mandatory_col_member')} value={row.member.name} />
        <ModalField label={t('mandatory_col_status')} value={t(mandatoryStatusKey(row.status) as any)} />
      </div>

      <hr style={detailsModalDividerStyle} />
      <ModalSection title={t('mandatory_details_section_coverage')} />
      <div style={detailsModalGridStyle}>
        <ModalField label={t('mandatory_col_last_renewal')} value={date(row.last_renewal)} />
        <ModalField label={t('mandatory_col_expiry')} value={expiry} />
      </div>
      <ModalField
        label={t('mandatory_label_sources')}
        value={row.sources.length > 0 ? row.sources.map((s) => t(mandatorySourceKey(s) as any)).join(', ') : dash}
      />

      <hr style={detailsModalDividerStyle} />
      <ModalSection title={t('mandatory_details_section_references')} />
      <div style={detailsModalGridStyle}>
        <ModalField label={t('mandatory_label_purchase')} value={row.purchase_id != null ? `#${row.purchase_id}` : dash} />
        <ModalField label={t('mandatory_label_payment')} value={row.billing_event_id != null ? `#${row.billing_event_id}` : dash} />
      </div>
    </div>
  );
}
