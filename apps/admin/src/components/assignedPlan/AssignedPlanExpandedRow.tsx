'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BILLING_FREQUENCY_NAMESPACE, cadenceFrequencyLabel, prepaidPaymentLabel } from '@/lib/billingFrequency';
import { prepaidBreakdownLabel } from '@/lib/prepaidBreakdown';
import { useApiClient } from '@/lib/apiClient';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDate, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
import { useToast } from '@/components/Toast';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { StatusBadge } from '@/components/StatusBadge';
import { assignedPlanActionKeys, assignedPlanStatusToggle, type AssignedPlanActionRequest, type AssignedPlanStatusMove } from './assignedPlanActions';
import { StatusToggle } from '@/components/StatusToggle';
import { showsBillingSimulations } from './assignedPlanBillingEvents';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { BillingDurationSummary, billingDurationItems } from '@/components/BillingDurationSummary';
import { CardSection } from '@/components/CardSection';
import { PlanMerchandiseSection } from '@/components/merchandise/PlanMerchandiseSection';
import {
  cardMutedTextStyle,
  cardTextLinkStyle,
  formErrorStyle,
  inlineActionsRowStyle,
  mutedTextColor,
  secondaryBtnSmall,
} from '@/components/formChrome';
import { cardSurfaceStyle, primaryBtnSmall } from '@/components/ui';
import { AssignedPlanDetailsModal } from './AssignedPlanDetailsModal';
import { AssignedPlanConfiguration } from './AssignedPlanConfiguration';
import { AssignedPlanHistory } from './AssignedPlanHistory';
import { ExampleTimeline } from '@/components/ExampleTimeline';
import { BillingEventSimulationPanel } from '@/components/BillingEventSimulationPanel';
import {
  exampleTimelineCycleNote,
  exampleTimelineRowCycle,
  exampleTimelineRowTone,
  formatExampleTimelineBilling,
} from '@/lib/exampleTimeline';
import { ReplacePlanDialog } from '@/components/ReplacePlanDialog';
import { activePlanConflict, conflictChoiceBody, type ActivePlanConflict, type ConflictChoice } from '@/lib/activePlanConflict';
import {
  ASSIGNED_PLAN_TIMELINE_CYCLE_NOTE_KEYS,
  ASSIGNED_PLAN_TIMELINE_STATUS_LABEL_KEYS,
} from './types';
import type { AssignedPlanDetail } from './types';
import { DraftBeneficiariesEditor } from './DraftBeneficiariesEditor';
import { EditSessionProvider, EditSessionRegistry, SaveFailedDialog } from '@/components/EditSession';
import { errorMessage, partiallySaved, runEditSession } from '@/lib/editSession';
import { ReviewChangesModal } from '@/app/[locale]/members/ReviewChangesModal';

// #786: an assignment is `active` from creation, so there is no pre-activation
// status left to Submit from. The dates-and-discount Edit form that only a
// `draft`/`awaiting_payment` assignment could open went with them; the
// assignment's commercial configuration is edited section by section in
// `AssignedPlanConfiguration` below.
//
// #924 stage 5 puts that editing behind the #797/#897 split the Membership Plan
// and Promotion cards already follow: expanding the row *reads* the assignment —
// every section read-only, no input, no checkbox, no section `Edit` button — and
// `⋮ → Edit` is the single entry point into Edit mode. The card-level flag below
// is what every writable section asks, so a section's controls are **absent**
// outside the mode rather than disabled, and leaving the mode closes every
// section editor with it.
// #4073: which statuses close or edit, and so which actions the row's `⋮`
// offers, are `assignedPlanActions.ts`'s — the row decides, the body performs.

function fmtDate(iso: string | null, s: GymFormatSettings) {
  return iso ? formatGymDate(iso, s) : null;
}

/** A stored calendar day (not an instant): never moved across a time zone. */
function fmtDay(iso: string | null, s: GymFormatSettings) {
  return iso ? formatGymDateOnly(iso, s) : null;
}

// The timeline's dates are plain `YYYY-MM-DD` strings, so they are formatted in
// the viewer's locale without going through a Date that would shift them by a
// timezone (the Plan card's `fmtTimelineDate` does the same).
function fmtTimelineDate(ymd: string, s: GymFormatSettings) {
  return formatGymDateOnly(ymd, s);
}

function fmtMoney(v: string | number | null) {
  return v != null ? `€${parseFloat(String(v)).toFixed(2)}` : '—';
}

/**
 * #958 (Q3 `share`) — the Assigned Plan card body, rendered by both hosts:
 * the Assigned Plans page's own list and the Member card's MEMBERSHIP PLANS
 * section, which expands a plan card into exactly these sections. That is
 * #806's rule applied to a read surface — one section list, one set of locale
 * keys, one snapshot read — and the reason the ticket's §"Snapshot structure"
 * can promise that `Membership Plan → Details` and
 * `Member → Assigned plan → Expanded` are understood through the same shape.
 *
 * `embedded` is the only difference between the two hosts, and it is about the
 * chrome around the sections rather than about any of their contents: the
 * Member's plan card already carries the plan's name, its status, its dates and
 * its own `⋮` (Assign new plan · Cancel · Details), so an embedded body renders
 * neither a second summary header nor a second context menu — and therefore
 * holds no Edit mode either, since `⋮ → Edit` is the single entry point into one
 * (#797). Expanding a plan on the Member page reads it; editing the assignment
 * stays on the Assigned Plans page, which is where its own card lives.
 */
export function AssignedPlanExpandedRow({
  assignedPlanId, onChanged, embedded = false, viewAsMemberId, startEditing = false, editToken = 0,
  actionRequest = null, onEditingChange, focusGrantId = null,
}: {
  assignedPlanId: number;
  onChanged: () => void;
  embedded?: boolean;
  /** #1533: open straight into Edit mode — a Draft just created from the Member card. */
  startEditing?: boolean;
  /** #1725: bumped by the host's own `⋮ → Edit` to open this body in Edit mode. */
  editToken?: number;
  /** #1191: the Member whose context this is; a Linked one reads and never edits. */
  viewAsMemberId?: number;
  /**
   * #4073: an action chosen from the row's own `⋮` in the collapsed row. The
   * body performs it once its detail has loaded; a new `seq` asks again.
   */
  actionRequest?: AssignedPlanActionRequest | null;
  /** #4073: tells the row whether this body is in Edit mode, so its `⋮` reads Edit or Done Editing. */
  onEditingChange?: (editing: boolean) => void;
  /** #4206 stage 4: a Merchandise grant a link asked to focus (Home → Merchandise's View). */
  focusGrantId?: number | null;
}) {
  const t = useTranslations('assigned_plans_page');
  const tStatus = useTranslations('status');
  // #1128: the Plan's cadence reads in the one billing-frequency vocabulary
  // ("Monthly", "Every 4 weeks"), never as the stored pair ("1 / month").
  const tFreq = useTranslations(BILLING_FREQUENCY_NAMESPACE);
  const gymFmt = useGymFormatSettings();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const loadedRef = useRef(false);

  const [detail, setDetail] = useState<AssignedPlanDetail | null>(null);
  const [loading, setLoading] = useState(true);
  // #1724: the Membership Fee Simulation starts collapsed.
  const [feeSimOpen, setFeeSimOpen] = useState(false);
  // #1810 — the Billing Event Forecast is collapsed by default; the chart above it is not.
  const [error, setError] = useState<string | null>(null);

  const [showDetails, setShowDetails] = useState(false);
  const [isEditing, setIsEditing] = useState(startEditing);
  useEffect(() => {
    if (editToken > 0) setIsEditing(true);
  }, [editToken]);
  // #1813: a body that was already mounted when its host asked for Edit mode
  // (the row expanded before `openInEditId` named it) still opens in it.
  useEffect(() => {
    if (startEditing) setIsEditing(true);
  }, [startEditing]);
  useEffect(() => {
    onEditingChange?.(isEditing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditing]);
  const [actionBusy, setActionBusy] = useState(false);
  const [closeStep, setCloseStep] = useState<'none' | 'confirm' | 'warn'>('none');
  const [closeWarnings, setCloseWarnings] = useState<string[]>([]);
  // #956's replacement conflict, answered by the activation since #1108 stage 1.
  const [replacement, setReplacement] = useState<ActivePlanConflict | null>(null);
  // #1108 stage 2: the two ways a Pending Payment row is paid from here.
  const [paymentStep, setPaymentStep] = useState<'none' | 'confirm_cash'>('none');
  // #1240: Cancel on a Draft is a hard delete, confirmed first.
  const [paymentLink, setPaymentLink] = useState<string | null>(null);
  // #2097: Save & Pay opens the payment modal (review, method, Pay) instead of
  // committing inline; nothing is committed or charged until Pay inside it.
  const [payModalOpen, setPayModalOpen] = useState(false);
  // #4606: the card's one edit session — every editable section registers its draft here, and
  // the card's Save sends them all (`runEditSession()`). Cancel, and Done Editing, discard them.
  const sessionRef = useRef<EditSessionRegistry | null>(null);
  if (sessionRef.current == null) sessionRef.current = new EditSessionRegistry();
  const [sessionSaving, setSessionSaving] = useState(false);
  // #4606: Save failed after another section was already written — the dialog's detail line.
  const [saveFailed, setSaveFailed] = useState<string | null>(null);

  // #613: impersonation-aware; actions that apply to the plan's status are shown, disabled when not permitted.
  const { canWrite: canWritePayments, isAdmin, readOnlyTitle } = useModuleAccess('PAYMENTS');

  // #4073: perform the action the row's `⋮` asked for, once the detail it acts
  // on has loaded. The row decided from its listed status; the loaded one is
  // asked again so a stale row cannot reach an action the plan no longer has.
  const performedSeqRef = useRef(0);
  useEffect(() => {
    if (!actionRequest || !detail || actionRequest.seq <= performedSeqRef.current) return;
    performedSeqRef.current = actionRequest.seq;
    // Edit toggles, so its own item is always valid to ask for here.
    const offered = actionRequest.key === 'edit'
      || assignedPlanActionKeys(detail.status, { editing: isEditing, embedded }).includes(actionRequest.key);
    if (!offered) return;
    switch (actionRequest.key) {
      case 'edit': setIsEditing((v) => !v); break;
      case 'details': setShowDetails(true); break;
      // Not passed by reference: an argument would land in `confirmReplacement` (#956).
      case 'save_and_pay': void startSaveAndPay(); break;
      case 'record_cash_payment': setPaymentStep('confirm_cash'); break;
      case 'send_payment_link': sendPaymentLink(); break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionRequest, detail]);

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    loadDetail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadDetail() {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<AssignedPlanDetail>(
        `/user-memberships/${assignedPlanId}${viewAsMemberId != null ? `?as_member_id=${viewAsMemberId}` : ''}`,
      );
      setDetail(data);
    } catch {
      setError(t('expanded_error'));
    } finally {
      setLoading(false);
    }
  }

  /**
   * #4257 stage 6: a segment of the status toggle performs what the `⋮`'s Pause,
   * Reactivate and Cancel did — the same routes, Cancel behind the same
   * confirmation (and its access warning), so no transition or rule moved.
   */
  function performStatusMove(move: AssignedPlanStatusMove) {
    if (move === 'close') setCloseStep('confirm');
    else runAction(move);
  }

  async function runAction(action: 'pause' | 'reactivate') {
    setActionBusy(true);
    try {
      await apiFetch(`/user-memberships/${assignedPlanId}/${action}`, { method: 'POST' });
      await loadDetail();
      onChanged();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setActionBusy(false);
    }
  }

  /**
   * **Save & Pay** (#1108 stage 2): `POST /:id/save-and-pay`, the point of no
   * return for a Draft. The row becomes Pending Payment — locked, waiting for
   * the member's card payment or a cash payment recorded here — or goes
   * straight to Active when its first cycle owes nothing.
   *
   * The 409 it may answer is #956's replacement conflict, asked here so the
   * replacement is confirmed before the member is asked to pay; the same
   * shared `ReplacePlanDialog` names what the activation will cancel,
   * recognised by shape through `activePlanConflict()` rather than by status
   * code alone.
   */
  async function saveAndPay(confirmReplacement: ConflictChoice = false) {
    setActionBusy(true);
    try {
      await apiFetch(`/user-memberships/${assignedPlanId}/save-and-pay`, {
        method: 'POST',
        body: JSON.stringify(conflictChoiceBody(confirmReplacement)),
      });
      setReplacement(null);
      await loadDetail();
      onChanged();
    } catch (err: any) {
      const conflict = confirmReplacement ? null : activePlanConflict(err);
      if (conflict) setReplacement(conflict);
      else {
        setReplacement(null);
        toast(err.message ?? t('error_generic'));
      }
    } finally {
      setActionBusy(false);
    }
  }

  /**
   * #4606 — the card's one Save: every section's draft, through the endpoint each always used.
   * Answers whether everything was written. A refusal before the first request (an invalid field)
   * or a failure of the first request leaves the card in Edit mode with its drafts; a failure
   * after a section was already written opens the dialog that reloads the plan.
   */
  async function saveSession(): Promise<boolean> {
    setSessionSaving(true);
    try {
      const result = await runEditSession(sessionRef.current!.collect());
      if (result.ok) return true;
      if (result.reason === 'invalid') {
        toast(result.message);
        return false;
      }
      const message = errorMessage(result.error, t('error_generic'));
      if (partiallySaved(result)) setSaveFailed(message);
      else toast(message);
      return false;
    } finally {
      setSessionSaving(false);
    }
  }

  /** #4606: Save leaves Edit mode once every draft is written. */
  async function saveEdits() {
    if (!(await saveSession())) return;
    setIsEditing(false);
    await loadDetail();
    onChanged();
  }

  /** #4606: Cancel discards every draft; leaving Edit mode is what drops them. */
  function cancelEdits() {
    setIsEditing(false);
  }

  async function refreshAfterFailedSave() {
    setSaveFailed(null);
    setIsEditing(false);
    await loadDetail();
    onChanged();
  }

  /**
   * #2097: open the payment modal for a Draft that has its version; else the plain commit.
   * #4606: in Edit mode the drafts are saved first, and a refused Save stops here.
   */
  async function startSaveAndPay() {
    if (isEditing) {
      if (!(await saveSession())) return;
      setIsEditing(false);
      await loadDetail();
    }
    if (detail?.product_set_id != null) setPayModalOpen(true);
    else saveAndPay();
  }

  /** A cash / manual first payment: `POST /:id/record-payment` writes it and activates. */
  async function recordCashPayment() {
    setActionBusy(true);
    try {
      await apiFetch(`/user-memberships/${assignedPlanId}/record-payment`, { method: 'POST', body: JSON.stringify({}) });
      setPaymentStep('none');
      await loadDetail();
      onChanged();
    } catch (err: any) {
      setPaymentStep('none');
      toast(err.message ?? t('error_generic'));
    } finally {
      setActionBusy(false);
    }
  }

  /** A staff-raised checkout link (`POST /payment-requests`), shown to copy for the member. */
  async function sendPaymentLink() {
    setActionBusy(true);
    try {
      const result = await apiFetch<{ checkoutUrl: string }>('/payment-requests', {
        method: 'POST',
        body: JSON.stringify({ user_membership_id: assignedPlanId }),
      });
      setPaymentLink(result.checkoutUrl);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setActionBusy(false);
    }
  }

  async function confirmClose() {
    setActionBusy(true);
    try {
      await apiFetch(`/user-memberships/${assignedPlanId}/close`, { method: 'POST', body: JSON.stringify({}) });
      setCloseStep('none');
      await loadDetail();
      onChanged();
    } catch (err: any) {
      if (err.status === 409 && Array.isArray(err.body?.warnings)) {
        setCloseWarnings(err.body.warnings);
        setCloseStep('warn');
      } else {
        setCloseStep('none');
        toast(err.message ?? t('error_generic'));
      }
    } finally {
      setActionBusy(false);
    }
  }

  async function confirmCloseWithWarnings() {
    setActionBusy(true);
    try {
      await apiFetch(`/user-memberships/${assignedPlanId}/close`, { method: 'POST', body: JSON.stringify({ confirm: true }) });
      setCloseStep('none');
      await loadDetail();
      onChanged();
    } catch (err: any) {
      setCloseStep('none');
      toast(err.message ?? t('error_generic'));
    } finally {
      setActionBusy(false);
    }
  }

  if (loading) {
    return <div style={panel}><p style={dim}>{t('expanded_loading')}</p></div>;
  }
  if (error || !detail) {
    return (
      <div style={panel}>
        <p style={{ ...formErrorStyle, margin: 0 }}>
          {error}{' '}
          <button onClick={loadDetail} style={cardTextLinkStyle}>{t('retry')}</button>
        </p>
      </div>
    );
  }

  // An embedded body has no `⋮`, so it can never be in Edit mode — every
  // section's controls are absent rather than disabled, exactly as they are on
  // the Assigned Plans page outside the mode (#897).
  // #1533: a Draft is the one assignment configured from the Member card too —
  // it has not been committed, so it keeps the full body, `⋮` and Edit mode.
  const hostEmbedded = embedded && detail.status !== 'in_cart';
  const editing = !hostEmbedded && isEditing;
  const statusToggle = assignedPlanStatusToggle(detail.status);

  return (
    <EditSessionProvider registry={sessionRef.current}>
    <div style={panel}>
      {/* #4073: the plan's `⋮` is the collapsed row's (its Actions column), so
          the body draws none; #1725: an embedded body draws no header either. */}
      {!embedded && (
        <div style={{ marginBottom: 16, display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 15 }}>{detail.plan_name ?? '—'}</div>
            {/* The badge stays only where the toggle selects no segment (In Cart,
                Pending Payment) or draws none (no transition from here). */}
            {(!statusToggle || !statusToggle.some((seg) => seg.value === detail.status)) && (
              <div style={{ marginTop: 4 }}>
                <StatusBadge status={detail.lifecycle_status} label={tStatus(detail.lifecycle_status as any)} />
              </div>
            )}
          </div>
          {/* #4257 stage 6: the status is the top-right toggle, not ⋮ Pause / Reactivate / Cancel. */}
          {statusToggle && (
            <StatusToggle
              tone="theme"
              ariaLabel={t('col_status')}
              value={detail.status}
              options={statusToggle.map((seg) => {
                const allowed = seg.move === 'close' ? isAdmin : canWritePayments;
                return {
                  value: seg.value,
                  label: tStatus(seg.value),
                  disabled: seg.move === null || !allowed,
                  title: seg.move !== null && !allowed ? readOnlyTitle : undefined,
                };
              })}
              onChange={(next) => {
                const move = statusToggle.find((seg) => seg.value === next)?.move;
                if (move) performStatusMove(move);
              }}
              disabled={actionBusy}
            />
          )}
        </div>
      )}

      {/* The sections below are ASSIGNED_PLAN_SECTION_ORDER, in that order
          (assignedPlanProfile.ts) — the Membership Plan card's own order with
          the three things only an assignment has. */}
      <CardSection label={t('section_members')} first>
        {/* #1240 PR 2 — side by side like the compact summaries around it,
            wrapping on a phone, instead of one name per line. */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 24px', fontSize: 14 }}>
          {detail.members.map((m) => (
            <span key={m.member_id}>
              {m.name} {m.is_owner ? <span style={{ color: mutedTextColor, fontSize: 12 }}>({t('label_owner')})</span> : null}
            </span>
          ))}
        </div>
        {/* #2879 stage 2 — a Draft's Members per Membership and beneficiaries, in Edit mode only. */}
        {editing && detail.status === 'in_cart' && (
          <DraftBeneficiariesEditor
            assignedPlanId={detail.id}
            canWrite={canWritePayments}
            readOnlyTitle={readOnlyTitle}
            saving={sessionSaving}
          />
        )}
      </CardSection>

      <CardSection label={t('section_pricing')}>
        {/* #1243 §2/§3 — the Plan card's compact `Label: Value` summary, and an
            Effective Price that is the contract's regular fee (the frozen
            agreed price, as the Plan card's Current Price is its regular one)
            rather than what the current cycle happens to charge: a free or
            promotional first cycle must not read as the price. */}
        <BillingDurationSummary
          items={billingDurationItems([
            {
              key: 'effective_price',
              label: t('detail_effective_price'),
              value: fmtMoney(detail.effective_price?.amount_incl_tax ?? detail.snapshot?.membership_fee_price ?? detail.membership_fee),
            },
            detail.billing_policy && {
              key: 'billing_frequency',
              label: t('label_billing_frequency'),
              value: cadenceFrequencyLabel(
                detail.billing_policy.recurring_billing_interval,
                detail.billing_policy.recurring_billing_unit,
                tFreq,
              ),
            },
            !!detail.purchased_at && {
              key: 'purchased_at', label: t('label_purchase_date'), value: fmtDate(detail.purchased_at, gymFmt),
            },
            { key: 'starts_at', label: t('label_start_date'), value: fmtDay(detail.starts_at, gymFmt) },
            {
              key: 'ends_at',
              label: t('label_end_date'),
              value: detail.ends_at ? fmtDay(detail.ends_at, gymFmt) : detail.lifecycle_status === 'cancelled' ? '—' : t('open_ended'),
            },
            !!detail.closed_at && {
              key: 'closed_at', label: t('label_closure_date'), value: fmtDate(detail.closed_at, gymFmt),
            },
            !!detail.next_billing_date && {
              key: 'next_billing_date',
              label: t('label_next_billing_date'),
              value: fmtDay(detail.next_billing_date, gymFmt),
            },
            !!detail.discount_reason && {
              key: 'discount_reason', label: t('label_discount_reason'), value: detail.discount_reason,
            },
          ])}
        />
      </CardSection>

      {/* #635 stage 6: the five sections the assignment's own snapshot owns —
          Billing & Duration, the Personal Membership Fee Benefit and the three
          benefit kinds as they were captured at assignment time, which since
          stage 3 is also what it bills. A later edit of the Plan or of a
          Product never moves these lines (§13/§17).

          #924 stage 5: they are the card's own sections now, not a nested group
          under a `MEMBERSHIP PLAN CONFIGURATION` heading the Plan card has no
          counterpart for (§1) — the component renders the contiguous slice of
          the order declaration named ASSIGNED_PLAN_CONFIGURATION_SECTIONS. */}
      <AssignedPlanConfiguration
        assignedPlanId={assignedPlanId}
        planStatus={detail.status}
        snapshot={detail.snapshot}
        promotions={detail.promotions}
        feeInclTax={detail.effective_price?.amount_incl_tax ?? null}
        feeTaxPercent={detail.effective_price?.applied_tax_rate ?? null}
        currentFee={detail.membership_fee}
        planAccess={detail.plan_access ?? []}
        feeScope={detail.membership_fee_scope ?? null}
        beneficiaries={detail.members ?? []}
        currentFeeByMember={detail.membership_fee_by_member ?? null}
        engineFeePromotions={detail.membership_fee_promotions ?? null}
        feePrepaidBreakdown={detail.example_timeline?.prepaidLump?.breakdown ?? null}
        cardEditing={editing}
        saving={sessionSaving}
        canWrite={canWritePayments}
        readOnlyTitle={readOnlyTitle}
        promotionsSelectable={detail.promotions_selectable === true}
        membershipPlanId={detail.membership_plan_id}
        ownerMemberId={detail.member_id}
        onChanged={() => { loadDetail(); onChanged(); }}
      />

      {/* #4206 stage 4 — the Merchandise the plan includes: one delivery
          instance per beneficiary, delivered and closed here (absent when the
          plan includes none). */}
      <PlanMerchandiseSection
        assignmentId={assignedPlanId}
        label={t('section_merchandise')}
        focusGrantId={focusGrantId}
      />

      {/* #2478 — there is no separate Promotions section any more: each
          applied Promotion is drawn under the Product it affects (or under
          the Membership Fee) by AssignedPlanConfiguration above, and its full
          snapshot opens in a detail modal. */}

      {/* #2553: both simulations are for a plan still being drafted or awaiting
          its first payment only. */}
      {showsBillingSimulations(detail.status) && (
        <>
      {/* #924 stage 3 (§7) — the MEMBERSHIP FEE SIMULATION: the Membership Plan
          card's Example Timeline, for this contract. One row per billing period
          of the assignment's own cadence, from the period containing today,
          each row's Status and Billing decided server-side by the very call the
          nightly run prices a cycle with (`resolveMembershipFee()`), so the
          table cannot advertise a charge the run does not make. An applied
          Promotion and the Personal Membership Fee Benefit are already in those
          numbers. Read-only by nature: computed on every read, persisted
          nowhere, and it charges nothing. */}
      <CardSection
        label={t('section_fee_simulation')}
        onHeaderClick={() => setFeeSimOpen((o) => !o)}
        action={
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setFeeSimOpen((o) => !o); }}
            aria-expanded={feeSimOpen}
            aria-label={t('section_fee_simulation')}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: mutedTextColor, fontSize: 13 }}
          >
            {feeSimOpen ? '▾' : '▸'}
          </button>
        }
      >
        {!feeSimOpen ? null : detail.example_timeline?.available ? (
          <>
            {detail.example_timeline.anchorDate && (
              <p style={{ ...cardMutedTextStyle, fontSize: 12, margin: '0 0 8px' }}>
                {t('timeline_anchor_note', {
                  date: fmtTimelineDate(detail.example_timeline.anchorDate, gymFmt),
                })}
              </p>
            )}
            <ExampleTimeline
              labels={{
                // #1130 stage 2 — the Cycle column, rendered only for the rows
                // the server reports an iteration for.
                cycle: t('col_cycle'),
                period: t('col_period'),
                dates: t('col_dates'),
                status: t('col_status'),
                billing: t('col_billing'),
              }}
              rows={detail.example_timeline.periods.map((row, i) => ({
                key: row.period,
                cycle: exampleTimelineRowCycle(
                  detail.example_timeline!.periods, detail.example_timeline!.cycle, i,
                ),
                // #3764 — the prorated first stretch reads as such, with the engine's days.
                period: row.proration
                  ? t('timeline_prorated_period')
                  : row.endsOn ? String(row.period) : `${row.period}+`,
                dates: (row.endsOn
                  ? `${fmtTimelineDate(row.startsOn, gymFmt)} – ${fmtTimelineDate(row.endsOn, gymFmt)}`
                  : t('timeline_dates_from', { date: fmtTimelineDate(row.startsOn, gymFmt) }))
                  + (row.proration
                    ? ` (${t('simulation_prorated', { days: row.proration.proratedDays, period: row.proration.periodDays })})`
                    : ''),
                status: t(ASSIGNED_PLAN_TIMELINE_STATUS_LABEL_KEYS[row.status] as any),
                billing: formatExampleTimelineBilling(
                  row,
                  t('timeline_no_charge'),
                  t('tax_included_suffix'),
                  // #946 / #2883 — the first Pre-paid period collects the whole Pre-paid
                  // Duration, so the cell says how many periods its amount covers, in
                  // the assignment's own cadence.
                  prepaidPaymentLabel(
                    row.prepaidPeriods,
                    detail.billing_policy ? {
                      interval: detail.billing_policy.recurring_billing_interval,
                      unit: detail.billing_policy.recurring_billing_unit,
                    } : null,
                    tFreq as any,
                  ),
                  // #3960 stage 3 — which periods a Promotion's lump collects, and at what price each.
                  prepaidBreakdownLabel(row.prepaidBreakdown, tFreq as never, (amount) => fmtMoney(amount)),
                ),
                tone: exampleTimelineRowTone(row),
              }))}
              cycleNote={(() => {
                // Whether this contract's cycle starts again is the engine's
                // answer (`auto_renew`, frozen onto the assignment) — the card
                // only words it.
                const note = exampleTimelineCycleNote(detail.example_timeline?.cycle ?? null);
                return note ? t(ASSIGNED_PLAN_TIMELINE_CYCLE_NOTE_KEYS[note] as any) : null;
              })()}
              footnotes={
                <p style={{ margin: '8px 0 0', fontSize: 11, color: mutedTextColor, fontStyle: 'italic' }}>
                  {t('timeline_disclaimer')}
                </p>
              }
            />
          </>
        ) : (
          // The server's `reason` is a single, known condition (this assignment
          // has no billing frequency), so it is said in the viewer's language
          // rather than relayed in English.
          <p style={dim}>{t('timeline_unavailable')}</p>
        )}
      </CardSection>

      {/* #924 stage 4 (§8/§9/§10) — the BILLING EVENT FORECAST: one group per
          billing *date*, listing every line that falls on it — the Membership
          Fee plus each Product and Additional Periodic Service this
          contract carries — where the Membership Fee Simulation above is one
          row per billing *period* about the fee alone. Neither replaces the
          other and neither may grow into the other.

          It is the Membership Plan card's own Billing Event Simulation, over
          the same engine and rendered by the same component, with this
          assignment as the context: its real `starts_at`, its applied
          Promotions, its frozen benefit lines and its Personal Membership Fee
          Benefit are all in the server's numbers. The page formats, it never
          prices (#817). Read-only: computed on every read, persisted nowhere,
          and it charges nothing. */}
      <CardSection label={t('section_billing_forecast')}>
        {/* #2470 — chart first, then the collapsed Billing Simulation Details.
            #2090: the chart draws every month, a month with nothing due as 0. */}
        <BillingEventSimulationPanel
          simulation={detail.billing_event_simulation}
          zeroToggle
          continuousMonths
          t={(key, values) => t(key as any, values as any)}
          formatDate={(date) => fmtTimelineDate(date, gymFmt)}
          detailsTitle={t('section_billing_simulation_details')}
          cycleNote={(() => {
            // #1130 stage 3 — the same marker the Membership Fee Simulation
            // above carries: whether this contract's cycle starts again is the
            // engine's answer, and the card only words it.
            const note = exampleTimelineCycleNote(detail.billing_event_simulation?.cycle ?? null);
            return note ? t(ASSIGNED_PLAN_TIMELINE_CYCLE_NOTE_KEYS[note] as any) : null;
          })()}
        />
      </CardSection>
        </>
      )}

      {/* #4479 — PLAN HISTORY, at the very bottom: the assignment's earlier versions (same anchor,
          the current one excluded), newest end first, each expanding into its own saved details.
          Read-only, and absent when there is no earlier version. */}
      <AssignedPlanHistory
        assignedPlanId={assignedPlanId}
        planStatus={detail.status}
        label={t('section_plan_history')}
        refreshKey={detail}
        viewAsMemberId={viewAsMemberId}
      />

      {/* #4606: the card's one Save and one Cancel, for every section above at
          once. #1240: a Draft closes with Save & Pay beside them, except on the
          Member card, whose Products tab has the one global Save & Pay (#1538). */}
      {editing && (
        <div style={inlineActionsRowStyle}>
          <button type="button" style={secondaryBtnSmall} disabled={sessionSaving} onClick={cancelEdits}>
            {t('cancel')}
          </button>
          <button type="button" style={detail.status === 'in_cart' && !embedded ? secondaryBtnSmall : primaryBtnSmall()}
            disabled={sessionSaving || actionBusy || !canWritePayments} title={readOnlyTitle}
            onClick={() => { void saveEdits(); }}>
            {sessionSaving ? t('saving') : t('action_draft_save')}
          </button>
          {detail.status === 'in_cart' && !embedded && (
            <button type="button" style={primaryBtnSmall()} disabled={sessionSaving || actionBusy || !canWritePayments}
              title={readOnlyTitle}
              onClick={() => { void startSaveAndPay(); }}>{t('action_save_and_pay')}</button>
          )}
        </div>
      )}

      <SaveFailedDialog
        open={saveFailed !== null}
        detail={saveFailed ?? ''}
        onRefresh={() => { void refreshAfterFailedSave(); }}
      />

      {detail.product_set_id != null && (
        <ReviewChangesModal
          productSetId={detail.product_set_id}
          open={payModalOpen}
          onClose={() => setPayModalOpen(false)}
          onCommitted={async ({ checkoutUrl }) => { setPayModalOpen(false); if (checkoutUrl) setPaymentLink(checkoutUrl); await loadDetail(); onChanged(); }}
        />
      )}

      {showDetails && (
        <AssignedPlanDetailsModal detail={detail} onClose={() => setShowDetails(false)} />
      )}

      {/* #956's one dialog, raised here since #1108 stage 1 moved the conflict
          onto the activation. Cancel clears the conflict and nothing else — no
          request, no reload, no collapse. */}
      <ReplacePlanDialog
        conflict={replacement}
        newPlanName={detail.plan_name}
        busy={actionBusy}
        onConfirm={() => saveAndPay(true)}
        onAdd={() => saveAndPay('add')}
        onCancel={() => setReplacement(null)}
      />

      {/* #1108 stage 2 — the cash payment is confirmed before it is written,
          with the amount the first cycle resolves to. */}
      <ConfirmDialog
        open={paymentStep === 'confirm_cash'}
        message={t('record_cash_confirm', { amount: fmtMoney(detail.membership_fee) })}
        confirmLabel={t('record_cash_confirm_label')}
        cancelLabel={t('action_close_dismiss_payment')}
        onConfirm={recordCashPayment}
        onCancel={() => setPaymentStep('none')}
      />
      {/* The checkout link is single-use and expires in ten minutes, so it is
          shown once to copy rather than stored anywhere in the page. */}
      <ConfirmDialog
        open={paymentLink !== null}
        message={`${t('payment_link_message')}\n\n${paymentLink ?? ''}`}
        confirmLabel={t('action_copy_link')}
        cancelLabel={t('action_close_dismiss_payment')}
        onConfirm={async () => {
          try { await navigator.clipboard.writeText(paymentLink ?? ''); toast(t('link_copied'), 'success'); } catch { /* clipboard unavailable: the link is on screen */ }
          setPaymentLink(null);
        }}
        onCancel={() => setPaymentLink(null)}
      />

      {/* #630: the menu action reads "Cancel" now, so the dialog can't label both
          its buttons with it — the confirm button spells out what it cancels and
          the dismiss button says what happens instead of a second "Cancel". */}
      <ConfirmDialog
        open={closeStep === 'confirm'}
        message={t('confirm_close')}
        confirmLabel={t('action_close_confirm')}
        cancelLabel={t('action_close_dismiss')}
        onConfirm={confirmClose}
        onCancel={() => setCloseStep('none')}
        busy={actionBusy}
      />
      <ConfirmDialog
        open={closeStep === 'warn'}
        message={t('confirm_close_with_warnings', { warnings: closeWarnings.join(', ') })}
        confirmLabel={t('action_close_confirm')}
        cancelLabel={t('action_close_dismiss')}
        onConfirm={confirmCloseWithWarnings}
        onCancel={() => setCloseStep('none')}
        busy={actionBusy}
      />
    </div>
    </EditSessionProvider>
  );
}

// #4268 — the expanded body is the app's themed card (Global Style → Card
// Background, Border, Border Width and Radius), set inside the DataTable's
// recessed expanded row rather than drawn on its `--gd-app-bg`. Only this body
// wears it: other DataTable expansions keep `listExpandedStyle` as they were.
const panel: React.CSSProperties = { ...cardSurfaceStyle, margin: '12px 16px', padding: '16px 24px' };

// #929/#924 stage 5: the card's chrome comes from `components/formChrome.ts`,
// so nothing here restates a muted sentence, a text link or an error line.
const dim = cardMutedTextStyle;
