'use client';

import React, { useEffect, useState } from 'react';
import { useApiClient } from '@/lib/apiClient';
import { PlanImageModal } from '@/app/[locale]/plans/PlanImageModal';
import type { PlanImageDetailsPlan } from '@/app/[locale]/plans/PlanImageDetails';
import type { AssignedPlanImage } from './assignedPlanImage';

type CataloguePlan = PlanImageDetailsPlan & { description: string | null };

/**
 * #4456 — the standard Membership Plan image modal (`PlanImageModal`, the Plans
 * list's own) opened from a Member's Assigned Plan row. The row already holds the
 * original image, so the modal opens on it at once; the Plan's description and
 * details are the catalogue Plan's (`GET /membership-plans/:id`, read on open),
 * exactly what the Plans list shows. A Plan that cannot be read (deleted since,
 * or a failed request) still shows its image.
 */
export function AssignedPlanImageViewer({ image, onClose }: {
  image: AssignedPlanImage | null;
  onClose: () => void;
}) {
  const { apiFetch } = useApiClient();
  const [plan, setPlan] = useState<CataloguePlan | null>(null);
  const planId = image?.membershipPlanId ?? null;

  useEffect(() => {
    setPlan(null);
    if (planId == null) return;
    let cancelled = false;
    apiFetch<CataloguePlan>(`/membership-plans/${planId}`)
      .then((row) => { if (!cancelled && row) setPlan(row); })
      .catch(() => { /* the image alone */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId, image]);

  return (
    <PlanImageModal
      target={image ? { name: image.name, imageUrl: image.imageUrl } : null}
      plan={plan}
      onClose={onClose}
    />
  );
}
