'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BILLING_FREQUENCY_NAMESPACE, cadenceFrequencyLabel } from '@/lib/billingFrequency';
import { useApiClient } from '@/lib/apiClient';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymAmount, formatGymDate, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
import { StatusBadge } from '@/components/StatusBadge';
import { CardSection } from '@/components/CardSection';
import { BillingDurationSummary, billingDurationItems } from '@/components/BillingDurationSummary';
import { cardMutedTextStyle, cardTextLinkStyle, formErrorStyle, innerCardStyle, mutedTextColor } from '@/components/formChrome';
import { AssignedPlanConfiguration } from './AssignedPlanConfiguration';
import { showsPlanHistory, type PlanHistoryEntry } from './assignedPlanHistory';

/**
 * #4479 — PLAN HISTORY, the last section of an Assigned Plan card: the earlier versions of this
 * assignment (the same `anchor_plan_snapshot_id`), newest end first, each a collapsed row that
 * expands into that version's own saved details. The current version is the card above it and is
 * never listed; which versions count and their order are the server's
 * (`GET /user-memberships/:id/plan-history`), this only draws them.
 *
 * Read-only by construction: every version renders `AssignedPlanConfiguration` outside Edit mode
 * and without write access, so no section offers an `Edit`, a toggle or a lifecycle action. An
 * assignment with no earlier version shows no section at all.
 */
export function AssignedPlanHistory({ assignedPlanId, planStatus, label, refreshKey, viewAsMemberId }: {
  assignedPlanId: number;
  planStatus: string;
  /** The section's title, resolved by the card that places it (its section order is the card's). */
  label: string;
  /** Changes whenever the card re-reads its detail, so an edit that made a new version shows here. */
  refreshKey?: unknown;
  viewAsMemberId?: number;
}) {
  const t = useTranslations('assigned_plans_page');
  const { apiFetch } = useApiClient();
  const [entries, setEntries] = useState<PlanHistoryEntry[] | null>(null);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const visible = showsPlanHistory(planStatus);

  async function load() {
    setError(false);
    try {
      const data = await apiFetch<{ entries: PlanHistoryEntry[] }>(
        `/user-memberships/${assignedPlanId}/plan-history${viewAsMemberId != null ? `?as_member_id=${viewAsMemberId}` : ''}`,
      );
      setEntries(data.entries ?? []);
    } catch {
      setError(true);
    }
  }

  useEffect(() => {
    if (visible) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignedPlanId, visible, refreshKey]);

  if (!visible) return null;
  if (!error && (entries === null || entries.length === 0)) return null;

  return (
    <CardSection label={label}>
      {error ? (
        <p style={{ ...formErrorStyle, margin: 0 }}>
          {t('plan_history_error')}{' '}
          <button type="button" onClick={load} style={cardTextLinkStyle}>{t('retry')}</button>
        </p>
      ) : (
        entries!.map((entry) => (
          <PlanHistoryRow
            key={entry.plan_snapshot_id}
            entry={entry}
            assignedPlanId={assignedPlanId}
            expanded={open.has(entry.plan_snapshot_id)}
            onToggle={() => setOpen((prev) => {
              const next = new Set(prev);
              if (next.has(entry.plan_snapshot_id)) next.delete(entry.plan_snapshot_id);
              else next.add(entry.plan_snapshot_id);
              return next;
            })}
          />
        ))
      )}
    </CardSection>
  );
}

function fmtInstant(iso: string | null, s: GymFormatSettings) {
  return iso ? formatGymDate(iso, s) : null;
}

/** A stored calendar day (not an instant): never moved across a time zone. */
function fmtDay(iso: string | null, s: GymFormatSettings) {
  return iso ? formatGymDateOnly(iso, s) : null;
}

function PlanHistoryRow({ entry, assignedPlanId, expanded, onToggle }: {
  entry: PlanHistoryEntry;
  assignedPlanId: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations('assigned_plans_page');
  const tStatus = useTranslations('status');
  const tFreq = useTranslations(BILLING_FREQUENCY_NAMESPACE);
  const gymFmt = useGymFormatSettings();
  const snap = entry.snapshot;
  const fee = snap.membership_fee_price != null ? Number(snap.membership_fee_price) : null;
  const from = fmtInstant(entry.valid_from, gymFmt) ?? '—';
  const until = fmtInstant(entry.valid_until, gymFmt) ?? '—';

  return (
    <div style={innerCardStyle}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        style={{
          all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 12,
          flexWrap: 'wrap', width: '100%', boxSizing: 'border-box',
        }}
      >
        <span style={{ color: mutedTextColor, fontSize: 13 }}>{expanded ? '▾' : '▸'}</span>
        <span style={{ fontWeight: 600, fontSize: 14 }}>{entry.plan_name ?? '—'}</span>
        <span style={{ ...cardMutedTextStyle, fontSize: 13 }}>
          {t('plan_history_period', { from, until })}
        </span>
        {fee != null && <span style={{ fontSize: 13 }}>{formatGymAmount(fee, gymFmt)}</span>}
        <StatusBadge status={entry.status} label={tStatus(entry.status as any)} />
      </button>

      {expanded && (
        <div style={{ marginTop: 12 }}>
          <CardSection label={t('section_members')}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 24px', fontSize: 14 }}>
              {entry.members.map((m) => (
                <span key={m.member_id}>
                  {m.name} {m.is_owner ? <span style={{ color: mutedTextColor, fontSize: 12 }}>({t('label_owner')})</span> : null}
                </span>
              ))}
            </div>
          </CardSection>

          <CardSection label={t('section_pricing')}>
            <BillingDurationSummary
              items={billingDurationItems([
                {
                  key: 'effective_price',
                  label: t('detail_effective_price'),
                  value: fee != null ? formatGymAmount(fee, gymFmt) : '—',
                },
                snap.recurring_billing_interval != null && snap.recurring_billing_unit != null && {
                  key: 'billing_frequency',
                  label: t('label_billing_frequency'),
                  value: cadenceFrequencyLabel(
                    snap.recurring_billing_interval, snap.recurring_billing_unit as any, tFreq,
                  ),
                },
                !!entry.purchased_at && {
                  key: 'purchased_at', label: t('label_purchase_date'), value: fmtInstant(entry.purchased_at, gymFmt),
                },
                { key: 'starts_at', label: t('label_start_date'), value: fmtDay(entry.starts_at, gymFmt) },
                {
                  key: 'ends_at',
                  label: t('label_end_date'),
                  value: entry.ends_at ? fmtDay(entry.ends_at, gymFmt) : t('open_ended'),
                },
                !!entry.closed_at && {
                  key: 'closed_at', label: t('label_closure_date'), value: fmtInstant(entry.closed_at, gymFmt),
                },
                { key: 'valid_from', label: t('plan_history_valid_from'), value: from },
                { key: 'valid_until', label: t('plan_history_valid_until'), value: until },
                !!entry.discount_reason && {
                  key: 'discount_reason', label: t('label_discount_reason'), value: entry.discount_reason,
                },
              ])}
            />
          </CardSection>

          {/* The version's own Billing & Duration, fee benefit, Product lines and Promotions, drawn
              by the very sections the current version uses — outside Edit mode and without write
              access, so nothing in it can be changed. */}
          <AssignedPlanConfiguration
            assignedPlanId={assignedPlanId}
            planStatus={entry.status}
            snapshot={snap}
            promotions={entry.promotions}
            feeInclTax={fee}
            feeScope={entry.membership_fee_scope}
            beneficiaries={entry.members}
            cardEditing={false}
            canWrite={false}
            onChanged={() => {}}
          />
        </div>
      )}
    </div>
  );
}
