'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { AssignmentsView } from '@/components/AssignmentsView';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';

/** #4840 — Members → Assigned Staff. */
export default function MembersAssignedStaffPage() {
  const locale = useLocale();
  const router = useRouter();
  const { activeGym, loading } = useGym();
  const { canRead } = useModuleAccess('MEMBERS');
  const refused = !loading && !!activeGym && !canRead;
  useEffect(() => { if (refused) router.replace(`/${locale}`); }, [refused]); // eslint-disable-line react-hooks/exhaustive-deps
  return canRead ? <AssignmentsView page="members" /> : null;
}
