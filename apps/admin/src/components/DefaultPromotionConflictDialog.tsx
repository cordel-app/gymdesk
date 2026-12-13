'use client';

// #4331 — why a Promotion cannot be applied by default for a Plan: it does not
// stack with the Promotions listed, each already applied by default there. The
// checkbox stays unticked; the one answer is Cancel. A thumbnail opens that
// Promotion's details.

import React from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from './ConfirmDialog';
import type { ConflictingDefaultPromotion } from '../lib/defaultPromotionConflict';

const thumbStyle: React.CSSProperties = {
  width: 40, height: 40, borderRadius: 6, objectFit: 'cover', display: 'block',
  border: '1px solid var(--gd-card-border, #e5e7eb)', background: 'var(--gd-card-bg, #fff)',
};

export function DefaultPromotionConflictDialog({
  conflicts, onClose, onOpenPromotion,
}: {
  conflicts: ConflictingDefaultPromotion[] | null;
  onClose: () => void;
  onOpenPromotion: (promotion: ConflictingDefaultPromotion) => void;
}) {
  const t = useTranslations('promotions');
  return (
    <ConfirmDialog
      open={conflicts !== null}
      title={t('default_conflict_title')}
      message={t('default_conflict_message')}
      details={conflicts && conflicts.length > 0 ? (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.6 }}>
          {conflicts.map((p) => {
            const src = p.image_thumbnail_url ?? p.image_url;
            return (
              <li key={p.id} style={{ marginBottom: 6 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, verticalAlign: 'middle' }}>
                  <button
                    type="button"
                    onClick={() => onOpenPromotion(p)}
                    aria-label={t('default_conflict_open', { name: p.name })}
                    title={t('default_conflict_open', { name: p.name })}
                    style={{ padding: 0, border: 'none', background: 'none', cursor: 'pointer' }}
                  >
                    {src
                      ? <img src={src} alt="" style={thumbStyle} />
                      : <span style={{ ...thumbStyle, display: 'inline-block' }} aria-hidden="true" />}
                  </button>
                  <span>{p.name}</span>
                </span>
              </li>
            );
          })}
        </ul>
      ) : undefined}
      cancelLabel={t('cancel')}
      onCancel={onClose}
    />
  );
}
