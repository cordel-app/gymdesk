'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import { PlanImageDetails, type PlanImageDetailsPlan } from './PlanImageDetails';

/** The image the viewer opens: the Plan's original image, never its thumbnail. */
export interface PlanImageModalTarget {
  name: string;
  imageUrl: string | null;
  /** Cache-buster for the image (the plan's `modified_at`). */
  version?: string | null;
}

/**
 * #2408 / #4456 — the standard Membership Plan image modal: the Plan's full-size
 * image, its description, then its pricing, billing and Products
 * (`PlanImageDetails`). One component for every screen that opens a Plan's
 * image — the Plans list and the Member card's Membership Plans section — so the
 * two cannot drift into two viewers. `plan` is the catalogue Plan when the caller
 * holds it; while it is not loaded (or could not be) the modal shows the image
 * alone.
 */
export function PlanImageModal({ target, plan, onClose }: {
  target: PlanImageModalTarget | null;
  plan: (PlanImageDetailsPlan & { description: string | null }) | null;
  onClose: () => void;
}) {
  const t = useTranslations('plans');
  return (
    <ProfessionalServiceImageModal
      target={target ? { name: target.name, imageUrl: target.imageUrl, description: plan?.description ?? null, version: target.version ?? null } : null}
      onClose={onClose}
      closeLabel={t('details_close')}
      noImageLabel={t('image_none')}
      noDescriptionLabel={plan ? t('viewer_no_description') : undefined}
    >
      {target && plan && <PlanImageDetails plan={plan} />}
    </ProfessionalServiceImageModal>
  );
}
