'use client';

// #3620 — the explanation shown when a change would put a Mandatory Staff Only
// Product into a Public Product Promotion. The change was refused by the API and
// nothing was saved: the dialog's one answer returns to the form as it was.

import React from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from './ConfirmDialog';
import type { StaffOnlyMandatoryConflict } from '../lib/promotionEnrollment';

export function StaffOnlyMandatoryConflictDialog({
  conflicts, onClose,
}: { conflicts: StaffOnlyMandatoryConflict[] | null; onClose: () => void }) {
  const t = useTranslations('promotion_enrollment');
  return (
    <ConfirmDialog
      open={conflicts !== null}
      title={t('conflict_title')}
      message={t('conflict_message')}
      details={conflicts && conflicts.length > 0 ? (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.6 }}>
          {conflicts.map((c) => (
            <li key={`${c.promotion_id}:${c.product_id}`}>
              {t('conflict_item', { product: c.product_name, promotion: c.promotion_name })}
            </li>
          ))}
        </ul>
      ) : undefined}
      cancelLabel={t('back')}
      onCancel={onClose}
    />
  );
}
