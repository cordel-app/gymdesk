'use client';

// #4283 — Members → Profile's "Deactivate member" button and the review modal it
// opens: the Member's remaining active services, grouped by type. UI only: the
// modal reads the three existing reads and writes nothing; Accept stays disabled
// because deactivating a Member is not implemented yet. Which items qualify is
// `deactivationReviewView.ts`'s.

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { CrudModal } from '@/components/CrudModal';
import { cardMutedTextStyle, cardSubLabelStyle } from '@/components/formChrome';
import { dangerBtnSmall } from '@/components/ui';
import { formatGymDateOnly } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import {
  deactivationReviewGroups,
  type DeactivationPlanRow,
  type DeactivationReviewGroup,
  type DeactivationReviewItem,
  type DeactivationWalletRow,
} from './deactivationReviewView';
import type { PurchasedProduct } from './purchasedProductsView';

const GROUP_LABEL_KEY = {
  recurring_product: 'deactivate_group_recurring_products',
  plan: 'deactivate_group_plans',
  professional_service: 'deactivate_group_professional_services',
} as const;

export function MemberDeactivateButton({ memberId }: { memberId: number }) {
  const t = useTranslations('members');
  const { apiFetch } = useApiClient();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<DeactivationReviewGroup[]>([]);

  async function openReview() {
    setOpen(true);
    setLoading(true);
    setError(null);
    setGroups([]);
    try {
      const [products, configuration, wallet] = await Promise.all([
        apiFetch<{ items: PurchasedProduct[] }>(`/members/${memberId}/products`),
        apiFetch<{ plans: DeactivationPlanRow[] }>(`/user-memberships/member/${memberId}/configuration`),
        apiFetch<DeactivationWalletRow[]>(`/members/${memberId}/professional-services/wallet`),
      ]);
      setGroups(deactivationReviewGroups({
        products: products?.items ?? [],
        plans: configuration?.plans ?? [],
        wallet: wallet ?? [],
      }));
    } catch (err: any) {
      setError(err?.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <button type="button" style={dangerBtnSmall()} onClick={openReview}>
        {t('deactivate_member')}
      </button>
      <CrudModal
        open={open}
        title={t('deactivate_review_title')}
        error={error}
        saveDisabled
        cancelLabel={t('deactivate_cancel')}
        saveLabel={t('deactivate_accept')}
        onCancel={() => setOpen(false)}
        onSave={() => { /* #4283: deactivation is not implemented yet; Accept is disabled. */ }}
      >
        {loading ? (
          <p style={cardMutedTextStyle}>{t('deactivate_loading')}</p>
        ) : error ? null : groups.length === 0 ? (
          <p style={cardMutedTextStyle}>{t('deactivate_no_active_services')}</p>
        ) : (
          <div data-testid="deactivate-review-groups">
            <p style={{ ...cardMutedTextStyle, marginTop: 0 }}>{t('deactivate_review_intro')}</p>
            {groups.map((g) => (
              <div key={g.kind} style={{ marginTop: 12 }}>
                <div style={cardSubLabelStyle}>{t(GROUP_LABEL_KEY[g.kind])}</div>
                <ul style={listStyle}>
                  {g.items.map((item) => <ReviewItem key={item.key} item={item} />)}
                </ul>
              </div>
            ))}
          </div>
        )}
      </CrudModal>
    </>
  );
}

function ReviewItem({ item }: { item: DeactivationReviewItem }) {
  const t = useTranslations('members');
  const gymFmt = useGymFormatSettings();
  const volume = item.kind === 'professional_service'
    ? t('deactivate_remaining_sessions', { count: item.quantity })
    : t('deactivate_quantity', { count: item.quantity });
  const showEnd = item.kind !== 'professional_service';
  return (
    <li style={itemStyle}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      {item.thumbnailUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={item.thumbnailUrl} alt="" style={thumbStyle} />
      ) : (
        <span aria-hidden="true" style={{ ...thumbStyle, display: 'inline-block' }} />
      )}
      <span style={{ minWidth: 0 }}>
        <span style={{ fontWeight: 500, fontSize: 14, display: 'block' }}>{item.name || '—'}</span>
        <span style={{ ...cardMutedTextStyle, fontSize: 12 }}>
          {volume}
          {showEnd && (
            <>
              {' · '}
              {item.endsAt
                ? t('deactivate_end_date', { date: formatGymDateOnly(item.endsAt, gymFmt) })
                : t('deactivate_no_end_date')}
            </>
          )}
        </span>
      </span>
      </div>
    </li>
  );
}

const listStyle: React.CSSProperties = { listStyle: 'disc', margin: '6px 0 0', paddingLeft: 20 };
const itemStyle: React.CSSProperties = { margin: '6px 0' };
const thumbStyle: React.CSSProperties = {
  width: 32, height: 32, borderRadius: 6, objectFit: 'cover', flexShrink: 0,
  background: 'var(--gd-input-bg, #f3f4f6)',
};
