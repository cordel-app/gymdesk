'use client';

// #634 §1/§2 — the Member's Membership Plans.
//
// It manages nothing but the Member's Membership Plans: Additional Products and
// the Billing Simulation are siblings of this section, never nested inside a
// plan (§13).
//
// #956 reversed §6/§14: a Member holds zero or one Membership Plan. Since
// #1325 PR 3b "+ Add Membership Plan" creates a ProductSet version (`POST
// /product-sets`) and commits it, and the server refuses a Member who is already
// on a plan with `409 active_plan_exists` — there is no confirmation to send
// from here. Superseding a specific plan is the explicit "Assign New Plan"
// action on the plan itself, which stays on the assignment flow for now.
//
// #1450/#1460: "+ Add Membership Plan" opens the Plans page's own Assign Plan
// to Member editor (`plans/AssignPlanToMembersEditor`, inline, no modal) with
// this Member preselected, so both entry points are one workflow. It creates a Draft that is configured and paid
// from its card; this section keeps no assignment form of its own.
//
// #1051 replaced the presentation. The section used to draw one metadata card
// per assignment — plan name and price in a header, six `CardDetailRow`s under
// them, its own `▸/▾` toggle — which was a second rendering of the very rows the
// Assigned Plans page lists. It now renders that page's own table
// (`components/assignedPlan/AssignedPlansTable`), so the columns, their
// headers, the chevron, the Status badge and the body they expand into are one
// declaration for both screens and a change to either reaches both. Four of its
// answers are the rule rather than the implementation:
//
//  * **Two tables, Active and Past** (§4), split on `is_live` exactly as the two
//    card groups were — the same assignments, in the same order, under the same
//    `Past plans` heading they already had.
//  * **The Member column is dropped** and the Plan names the row. On a list
//    already scoped to one person their name identifies nothing, and #1011
//    would have pinned it on a phone while hiding the Plan behind it. Every
//    other column is the Assigned Plans page's, including its locale keys.
//  * **The actions stay in the `⋮`** (#958's Q2 `menu`) — `Assign New Plan`,
//    `Cancel Plan`, `Details` — handed to the table as `rowActions` rather than
//    declared by it, because they are the Member card's actions and not the
//    list's. A historical row offers `Details` alone.
//  * **The expansion still reads** (`embedded`, #958): editing an assignment
//    stays on the Assigned Plans page, where its own card lives, since `⋮ →
//    Edit` is the single entry point into an Edit mode (#797).
//
// Nothing the cards showed is lost: the price and the next billing date are the
// expanded body's PRICING section, and Created by / Created at are in
// `⋮ → Details` with the audit link — which is where #799 puts an actor.

import React, { useEffect, useRef, useState } from 'react';
import { isListedInStaffPlanPicker } from '@/lib/planAssignability';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { viewBillingEventsPath } from '@/components/assignedPlan/assignedPlanBillingEvents';
import { useApiClient } from '@/lib/apiClient';
import type { AssignablePlan } from '../plans/AssignPlanToMembersEditor';
import { apiErrorMessage } from '@/lib/apiClient';
import { formControlStyle, formErrorStyle, inlineEditorStyle, secondaryBtnSmall } from '@/components/formChrome';
import { addPurchaseAction, PENDING_PURCHASE_BLOCKED_KEY } from './pendingPurchaseBlock';
import type { ContextMenuItem } from '@/components/ContextMenu';
import { AssignPlanToMembersEditor } from '../plans/AssignPlanToMembersEditor';
import { AssignedPlansTable, type AssignedPlanRowHelpers } from '@/components/assignedPlan/AssignedPlansTable';
import { PAST_PLANS_DEFAULT_SORT } from '@/components/assignedPlan/assignedPlanSort';
import { AssignedPlanDetailsDialog } from '@/components/assignedPlan/AssignedPlanDetailsDialog';
import { cardSubLabelStyle } from '@/components/formChrome';
import { primaryBtnSmall } from '@/components/ui';
import type { MemberPlanRow, ProductSetRow } from './membershipConfiguration';
import { addedCartPlans, addedPlanRemovePath, canConfigureInCartPlan, canEditLivePlan, pastPlans, pendingPaymentPlanSets, planImmediateCancellationAction, planReactivationAction, visiblePlans } from './membershipPlansView';
import { PendingPaymentPlans } from './PendingPaymentPlans';
import { focusPlanGrantFromSearch } from '@/lib/merchandiseDelivery';


interface Props {
  memberId: number;
  /** The Member the add workflow is launched from — preselected in it (#1450). */
  memberName: string;
  memberEmail: string;
  plans: MemberPlanRow[];
  /** #1325 PR 3b: the member's in-flight ProductSet versions. */
  productSets?: ProductSetRow[];
  /** #2747 stage 2: plans cancelled while awaiting their first payment, never assigned. */
  canWrite: boolean;
  /** Re-reads the Member's configuration and re-runs the Billing Simulation (§12). */
  onChanged: () => void;
  onCancelPlan: (plan: MemberPlanRow) => void;
  /** #3114: mark a cancelling plan for reactivation in the open In Cart, or un-mark it. */
  onReactivatePlan: (plan: MemberPlanRow, action: 'mark' | 'unmark') => void;
  /** #3358: Cancel Immediately (mark) on a plan cancelling at its period end, or its undo (unmark). */
  onCancelImmediately: (plan: MemberPlanRow, action: 'mark' | 'unmark') => void;
  /** #3355 stage 1 — the member owns a Purchase awaiting payment: `+ Add Membership Plan` opens nothing. */
  purchasePending?: boolean;
}

export function MemberMembershipPlans({
  memberId, memberName, memberEmail, plans, productSets = [], canWrite, onChanged, onCancelPlan, onReactivatePlan, onCancelImmediately, purchasePending = false,
}: Props) {
  const t = useTranslations('members');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const optionsLoadedRef = useRef(false);

  const [adding, setAdding] = useState(false);
  // #3355 stage 1: the red notice a blocked `+ Add Membership Plan` shows; gone once nothing is pending.
  const [addBlocked, setAddBlocked] = useState(false);
  useEffect(() => { if (!purchasePending) setAddBlocked(false); }, [purchasePending]);
  // #1533: the Draft just created from the picker — opened in Edit mode in the list.
  const [newDraftId, setNewDraftId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [options, setOptions] = useState<AssignablePlan[]>([]);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [optionsError, setOptionsError] = useState(false);
  // #958: the Assigned Plan whose Details are open, if any — one dialog for the
  // whole section rather than one mounted per row.
  const [detailsPlanId, setDetailsPlanId] = useState<number | null>(null);
  // #1107: Past plans is a collapsible card, collapsed whenever the section mounts.
  const [pastOpen, setPastOpen] = useState(false);
  // #4206 stage 4: Home → Merchandise's View on a plan grant names the parent plan and the grant
  // (`?member=&plan=&grant=`): that plan's row expands (Past opens if it is there) and the
  // beneficiary's Merchandise row is focused. Read once per member.
  const [focusPlan, setFocusPlan] = useState<{ planId: number; grantId: number | null } | null>(null);
  const focusedFor = useRef<number | null>(null);
  useEffect(() => {
    if (focusedFor.current === memberId || typeof window === 'undefined') return;
    const focus = focusPlanGrantFromSearch(window.location.search, memberId);
    if (focus && !plans.some((p) => p.id === focus.planId)) return; // not loaded yet (or not this member's)
    focusedFor.current = memberId;
    setFocusPlan(focus);
    if (focus && !plans.some((p) => p.id === focus.planId && p.is_live)) setPastOpen(true);
  }, [memberId, plans]);

  // #3818: staff may assign any Active plan, Public or Staff Only. The server
  // enforces the same rule on assignment, so this filter only keeps the picker
  // from offering something the API would refuse.
  useEffect(() => {
    if (!adding || optionsLoadedRef.current) return;
    optionsLoadedRef.current = true;
    setOptionsLoading(true);
    setOptionsError(false);
    // #1659: Active plans (Public and Staff Only, #3818) plus Draft plans,
    // listed with their status; a Draft is shown but not selectable.
    apiFetch<AssignablePlan[]>('/membership-plans')
      .then((rows) => setOptions((Array.isArray(rows) ? rows : []).filter(isListedInStaffPlanPicker)))
      .catch(() => {
        // A failed load must not be remembered as "loaded": reopening retries.
        optionsLoadedRef.current = false;
        setOptions([]);
        setOptionsError(true);
      })
      .finally(() => setOptionsLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adding]);

  const live = plans.filter((p) => p.is_live);
  // #1538: one version at a time — a Draft replaces the Active snapshot in the view.
  const visible = visiblePlans(plans);
  // #2887/#3086: the Past list and its count come from one decision. Cancelled
  // never-assigned plans are not drawn as a summary above the table.
  const history = pastPlans(plans);
  // #2742: a plan the member chose in the Members App and has not paid yet has no
  // assignment row until the payment activates it; it is listed in Active from its
  // ProductSet version, labelled by that version's own `pending_payment` status.
  const pendingSets = pendingPaymentPlanSets(productSets);
  const addedSets = addedCartPlans(productSets);
  // #2125: a Member may hold several plans — the same plan twice included — so the picker offers
  // every assignable Plan; whether the new one is added beside the live ones or replaces them is
  // the Add-or-Replace dialog's question.
  const selectable = options;

  // #1538 stage 3: `⋮ → Edit` on the running plan. Editing never touches the
  // Active version: it starts a Draft that is a copy of the Active version's own
  // configuration (#2091 — not re-frozen from the catalogue Plan), which replaces the
  // Active row in the view and is opened in Edit mode. Cancel on the Draft
  // deletes it and the Active plan is back; Save & Pay commits it.
  // #2966 stage 5: removing a plan staff added to the in-cart Draft. Nothing was charged, so there
  // is no confirmation; the server refuses anything that is not that Draft's own added plan.
  async function removeAddedPlan(row: { id: number; status?: string | null }) {
    const path = addedPlanRemovePath(row);
    if (!path) return;
    try {
      await apiFetch(path, { method: 'DELETE' });
    } finally {
      onChanged();
    }
  }

  async function editPlan(plan: MemberPlanRow) {
    if (plan.membership_plan_id == null) return;
    setCreating(true);
    setCreateError(null);
    try {
      const row = await apiFetch<{ id: number }>(`/user-memberships/${plan.id}/edit-draft`, { method: 'POST' });
      setNewDraftId(row.id);
      onChanged();
    } catch (err: any) {
      setCreateError(apiErrorMessage(err) ?? t('edit_plan_error'));
    } finally {
      setCreating(false);
    }
  }

  function startAdding() {
    // #3355 stage 1: no new purchase while one awaits payment — say so under the button instead.
    if (addPurchaseAction(purchasePending) === 'blocked') { setAddBlocked(true); return; }
    setAdding(true);
  }

  /**
   * The Member card's own actions on one of its plans. `Edit` and
   * `Delete` (a Draft) / `Cancel` (any other status) are the live plan's lifecycle actions, so a historical row
   * carries neither — "the exact available actions should follow the plan's
   * status". `Details` is every row's: reading what a past assignment was
   * agreed with is the whole point of keeping it.
   */
  function rowActions(plan: MemberPlanRow, helpers: AssignedPlanRowHelpers): ContextMenuItem[] {
    // #1191: a Linked plan is the owner's contract seen from another Member —
    // it offers no Edit or Cancel Plan, only Details.
    const lifecycleItems: ContextMenuItem[] = canWrite && plan.is_live && plan.assignment_relationship !== 'linked'
      ? [
        // #1725: a Draft is configured in place — the row's own Edit opens it.
        // #4434: never on a plan added beside the cart's own (`canConfigureInCartPlan()`).
        ...(canConfigureInCartPlan(plan)
          ? [{ label: t('action_edit_plan'), onClick: () => helpers.startEdit(plan.id) }]
          : []),
        ...(canEditLivePlan(plan)
          ? [{ label: t('action_edit_plan'), onClick: () => void editPlan(plan), disabled: creating }]
          : []),
        // #3961: no `Assign New Plan` here — `+ Add Membership Plan` under the
        // list is the one entry point for assigning a plan.
        // #2971: a Draft is still in the cart, so it is deleted (`DELETE
        // /:id/draft`, the host's discard confirmation); every other status is
        // cancelled through the existing cancellation workflow.
        ...(plan.status === 'in_cart'
          ? [{ label: t('action_delete_draft_plan'), onClick: () => onCancelPlan(plan), danger: true }]
          : plan.status === 'to_be_canceled'
            ? [{ label: t('action_undo_cancel_plan'), onClick: () => onCancelPlan(plan) }]
          : plan.status !== 'cancelled' && plan.status !== 'active_cancel_at_period_end'
            ? [{ label: t('action_cancel_live_plan'), onClick: () => onCancelPlan(plan), danger: true }]
            : []),
      ]
      : [];
    // #3114: a plan cancelling at its period end is not live, so its Reactivate (and the Undo of a
    // marked one) is decided outside the live plan's actions; nothing changes until Save & Pay.
    const reactivation = canWrite ? planReactivationAction(plan) : null;
    const reactivationItems: ContextMenuItem[] = reactivation === 'mark'
      ? [{ label: t('action_reactivate_plan'), onClick: () => onReactivatePlan(plan, 'mark') }]
      : reactivation === 'unmark'
        ? [{ label: t('action_undo_reactivate_plan'), onClick: () => onReactivatePlan(plan, 'unmark') }]
        : [];
    // #3358: Cancel Immediately brings a scheduled cancellation forward to today, in the open In Cart.
    const immediate = canWrite ? planImmediateCancellationAction(plan) : null;
    const immediateItems: ContextMenuItem[] = immediate === 'mark'
      ? [{ label: t('action_cancel_plan_immediately'), onClick: () => onCancelImmediately(plan, 'mark'), danger: true }]
      : immediate === 'unmark'
        ? [{ label: t('action_undo_cancel_plan_immediately'), onClick: () => onCancelImmediately(plan, 'unmark') }]
        : [];
    return [
      ...lifecycleItems,
      ...reactivationItems,
      ...immediateItems,
      { kind: 'details' as const, label: t('action_details'), onClick: () => setDetailsPlanId(plan.id) },
      // #2553: shared with the Assigned Plans page.
      {
        label: t('action_view_billing_events'),
        onClick: () => router.push(viewBillingEventsPath(locale, {
          id: plan.id, plan_name: plan.plan_name, member_id: memberId, member_name: memberName,
        })),
      },
    ];
  }

  return (
    <div>
      {/* ACTIVE — the ticket's §4 split, over the Assigned Plans page's table. */}
      {/* #1703: an in-flight (Draft) plan carries no sub-label; the status badge says it. */}
      {visible.heading !== 'draft' && <div style={subLabel}>{t('membership_plans_active')}</div>}
      <PendingPaymentPlans sets={pendingSets} spaced={visible.rows.length > 0 || addedSets.length > 0} />
      {/* #4434: a plan staff assign is always an Assigned Plan row of the table below; this lists
          only a plan the member added to their own cart in the Members App, which has no assignment. */}
      <PendingPaymentPlans sets={addedSets} spaced={visible.rows.length > 0} status="in_cart" onRemove={canWrite ? removeAddedPlan : undefined} />
      {(visible.rows.length > 0 || (pendingSets.length === 0 && addedSets.length === 0)) && (
        <AssignedPlansTable
          rows={visible.rows}
          loadingText={t('add_membership_plan_loading')}
          emptyText={t('no_active_membership_plans')}
          onChanged={onChanged}
          scope="member"
          embedded
          viewAsMemberId={memberId}
          rowActions={rowActions}
          // #4434: a plan just added beside the cart's own is not opened in Edit mode.
          openInEditId={visible.rows.some((r) => r.id === newDraftId && r.added_to_cart) ? null : newDraftId}
          focusPlan={focusPlan}
        />
      )}

      {createError && !adding && <p style={{ ...formErrorStyle, margin: '8px 0' }}>{createError}</p>}

      {/* #2125: adding is always possible — a Member may hold several plans. When one is already
          live, the assignment answers the Add-or-Replace dialog instead of refusing. */}
      {canWrite && !adding && (
        <button onClick={startAdding} style={addBtn}>{t('add_membership_plan')}</button>
      )}
      {canWrite && !adding && addBlocked && (
        <p role="alert" style={{ ...formErrorStyle, margin: '6px 0 0' }} data-pending-purchase-blocked>
          {t(PENDING_PURCHASE_BLOCKED_KEY)}
        </p>
      )}

      {/* #1450/#1460: the one Assign Plan to Member workflow (the Plans page's
          inline editor), launched with this Member selected. It creates a Draft, which
          appears in the list above and is configured and paid from its card. */}
      {adding && (
        <>
          {optionsLoading && <p style={{ margin: '8px 0' }}>{t('add_membership_plan_loading')}</p>}
          {!optionsLoading && selectable.length === 0 && (
            <div style={{ ...inlineEditorStyle, margin: '10px 0' }}>
              <p style={{ ...formErrorStyle, margin: 0 }}>
                {t(optionsError ? 'add_membership_plan_options_error' : 'no_assignable_membership_plans')}
              </p>
              <div style={{ marginTop: 10 }}>
                <button onClick={() => setAdding(false)} style={secondaryBtnSmall}>{t('add_membership_plan_cancel')}</button>
              </div>
            </div>
          )}
          {!optionsLoading && selectable.length > 0 && (
            <AssignPlanToMembersEditor
              planOptions={selectable}
              initialMember={{ id: memberId, name: memberName, email: memberEmail }}
              onCancel={() => setAdding(false)}
              onAssigned={(created) => {
                setAdding(false);
                // #1692: open the card of the plan just assigned.
                if (created) setNewDraftId(created.id);
                onChanged();
              }}
            />
          )}
        </>
      )}

      {/* PAST — the same table, so a terminated assignment reads exactly as a
          live one does. Absent rather than empty, as the card group was. */}
      {history.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <button
            type="button"
            onClick={() => setPastOpen((o) => !o)}
            aria-expanded={pastOpen}
            style={{
              ...subLabel, display: 'flex', alignItems: 'center', gap: 8, width: '100%',
              background: 'none', border: 'none', padding: 0, margin: 0, cursor: 'pointer', textAlign: 'left',
            }}
          >
            <span>{t('membership_plans_history')}</span>
            <span>({history.length})</span>
            <span aria-hidden="true" style={{ marginLeft: 'auto' }}>{pastOpen ? '▾' : '▸'}</span>
          </button>
          {pastOpen && history.length > 0 && (
            <AssignedPlansTable
              rows={history}
              loadingText={t('add_membership_plan_loading')}
              emptyText={t('no_active_membership_plans')}
              onChanged={onChanged}
              scope="member"
              embedded
              viewAsMemberId={memberId}
              rowActions={rowActions}
              focusPlan={focusPlan}
              defaultSort={PAST_PLANS_DEFAULT_SORT}
            />
          )}
        </div>
      )}

      {/* The app's existing Assigned Plan Details modal, shared rather than
          re-drawn: what it shows is this assignment's own record, including the
          actor and the audit link. */}
      {detailsPlanId != null && (
        <AssignedPlanDetailsDialog assignedPlanId={detailsPlanId} viewAsMemberId={memberId} onClose={() => setDetailsPlanId(null)} />
      )}
    </div>
  );
}

// #929: the look is `components/formChrome.ts` — this section aliases the shared
// objects rather than restating them.
const subLabel = cardSubLabelStyle;
const addBtn = primaryBtnSmall();
