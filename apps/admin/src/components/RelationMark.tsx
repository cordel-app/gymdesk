'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { listNameBadgeAccentStyle, listNameBadgeStyle } from '@/components/listChrome';
import { relationMark, type Relation } from '@/lib/staffAssignments';

/** #4840 — *Permanent*, or *From sessions* for a relation that starts and ends by itself. */
export function RelationMark({ relation }: { relation: Relation }) {
  const t = useTranslations('staff_assignments');
  const mark = relationMark(relation);
  if (!mark) return null;
  return (
    <span style={mark === 'permanent' ? listNameBadgeAccentStyle : listNameBadgeStyle} title={t(`${mark}_hint`)}>{t(mark)}</span>
  );
}
