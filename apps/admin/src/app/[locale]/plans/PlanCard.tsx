'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { StatusBadge } from '@/components/StatusBadge';
import { cardSurfaceStyle } from '@/components/ui';
import { CardSquareImage } from '@/components/CardGrid';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { listNameBadgeStyle } from '@/components/listChrome';
import type { PlanCardBenefit } from './planProfile';

const MAX_BENEFITS = 4;

export interface PlanCardData {
  id: number;
  name: string;
  lifecycle_status: string;
  statusLabel: string;
  /** Enrollment status chip (#1513), shown left of the lifecycle status. */
  enrollment_status: string;
  enrollmentStatusLabel: string;
  member_count?: number | null;
  /** Already formatted by the page (server amounts, no arithmetic here). */
  priceText: string;
  /** VAT note under the price; null when the plan has no price. */
  taxNote: string | null;
  periodText: string | null;
  /** #4071: each line with its Product's own frequency and its Optional flag. */
  benefits: PlanCardBenefit[];
  /** The plan's own image (#1514); null renders no image area at all (#1712). */
  imageUrl?: string | null;
  /** Cache-buster for the image, the row's `modified_at`. */
  imageVersion?: string | null;
}

/**
 * One Membership Plan in the card grid (#1369). Presentation only.
 *
 * #4072: like a Product card, it ends in a *Show all attributes* toggle that
 * expands the card in place into `children` — the page's one read-only plan
 * body, the same one the List row and `⋮ → Details` open.
 */
export function PlanCard({ plan, menuItems, active, onImageClick, dragHandle, expanded, onToggle, children, domId }: {
  plan: PlanCardData;
  /** The element id `⋮ → Details` scrolls to. */
  domId?: string;
  /** #4072: whether the card shows its full attributes below the summary. */
  expanded: boolean;
  onToggle: () => void;
  /** The expanded body, rendered only while `expanded`. */
  children?: React.ReactNode;
  /** #3989: the dotted grip that reorders the plan; `null` when it cannot be moved. */
  dragHandle?: React.ReactNode;
  menuItems: ContextMenuItem[];
  active: boolean;
  /** #2408: opens the plan image viewer. */
  onImageClick?: () => void;
}) {
  const t = useTranslations('plans');
  const shown = plan.benefits.slice(0, MAX_BENEFITS);
  const extra = plan.benefits.length - shown.length;
  return (
    <div id={domId} style={{ ...cardSurfaceStyle, overflow: 'hidden', display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1, outline: active ? '2px solid var(--brand, #6c63ff)' : undefined }}>
      {/* Same square image the Exercise cards use; absent → no empty container. */}
      {plan.imageUrl && (
        <div role="button" tabIndex={0} aria-label={plan.name} style={{ cursor: 'zoom-in' }}
          onClick={() => onImageClick?.()}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onImageClick?.(); } }}>
          <CardSquareImage src={plan.imageUrl} alt={plan.name} version={plan.imageVersion} placeholder={null} />
        </div>
      )}
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10, flex: 1 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          {dragHandle}
          <div style={{ fontWeight: 700, fontSize: 16, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }} title={plan.name}>{plan.name}</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <StatusBadge status={plan.enrollment_status === 'public' ? 'active' : plan.enrollment_status === 'staff_only' ? 'paused' : 'inactive'} label={plan.enrollmentStatusLabel} />
          <StatusBadge status={plan.lifecycle_status} label={plan.statusLabel} />
          <ContextMenu items={menuItems} ariaLabel={`Actions for ${plan.name}`} />
        </div>
      </div>
      <div>
        <span style={{ fontSize: 26, fontWeight: 700 }}>{plan.priceText}</span>
        {plan.periodText && <span style={{ fontSize: 13, color: 'var(--gd-text-muted, #888)', marginLeft: 6 }}>/ {plan.periodText}</span>}
        {plan.taxNote && <div style={{ fontSize: 12, color: 'var(--gd-text-muted, #888)', marginTop: 2 }}>{plan.taxNote}</div>}
      </div>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, flex: 1 }}>
        {shown.length === 0
          ? <li style={{ color: 'var(--gd-text-muted, #888)', listStyle: 'none', marginLeft: -18 }}>{t('card_no_benefits')}</li>
          : shown.map((b) => (
              <li key={b.key}>
                {b.label}
                {b.frequencyLabel && <span style={{ color: 'var(--gd-text-muted, #888)' }}> · {b.frequencyLabel}</span>}
                {b.optional && <span style={listNameBadgeStyle}>{t('viewer_optional_tag')}</span>}
              </li>
            ))}
        {extra > 0 && <li style={{ color: 'var(--gd-text-muted, #888)', listStyle: 'none', marginLeft: -18 }}>{t('card_more_benefits', { n: extra })}</li>}
      </ul>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderTop: '1px solid var(--gd-card-border, #eee)', paddingTop: 10 }}>
        <span style={{ fontSize: 13, color: 'var(--gd-text-muted, #888)' }}>{t('members_count', { n: plan.member_count ?? 0 })}</span>
      </div>
      </div>
      {/* #4072: the Product card's expander (ProductCardHeader), same look. */}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%',
          padding: '10px 16px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13,
          borderTop: '1px solid var(--gd-card-border, #eee)', color: 'inherit',
        }}
      >
        <span>{expanded ? t('hide_all_attributes') : t('show_all_attributes')}</span>
        <span aria-hidden style={{ transform: expanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
      </button>
      {expanded && children}
    </div>
  );
}
