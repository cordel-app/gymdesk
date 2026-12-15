'use client';

/**
 * #1051 — one Assigned Plans list, rendered by every screen that shows
 * Assigned Plans.
 *
 * The Assigned Plans page (`financials/assigned-plans`) declared its columns,
 * its `DataTable` and its expansion inline, and the Member card drew the same
 * assignments a second way: a stack of metadata cards with `CardDetailRow`s and
 * its own `▸/▾` toggle. Two renderings of one entity is exactly what the ticket
 * removes — *"There should be one source of truth for the Assigned Plans UI so
 * future changes remain consistent across the application"* — so the table, its
 * columns, its chevron, its status presentation and the body it expands into
 * live here and both screens render this component.
 *
 * Three of its properties are the rule rather than the implementation:
 *
 *  * **The scope decides which column is the row's identity, and nothing else.**
 *    `gym` is the Assigned Plans page: it lists every member's assignments, so
 *    the Member names the row (#1011's `mobile: 'name'`) and the Plan is a
 *    secondary column — unchanged, byte for byte, from what that page declared.
 *    `member` is a list already scoped to one person, where repeating their name
 *    on every row identifies nothing and would leave a phone showing that name
 *    twice with the Plan hidden behind it, so the **Plan** names the row. Every
 *    other column, its header, its formatting and its order are the same.
 *  * **Every row's `⋮` is in the collapsed row** (#4073, the Products list's
 *    Actions column). `rowActions` is how a screen puts its own menu there (the
 *    Member card's member-level actions); a screen that passes none — the
 *    Assigned Plans page — gets the plan's own actions, decided from the row by
 *    `assignedPlanActions.ts` and performed by the expanded body, which the row
 *    opens and hands the request to (`actionRequest`). The body draws no menu
 *    of its own, so staff reach every action without expanding the row first.
 *  * **`embedded` is still #958's answer.** Expanding a plan on the Member card
 *    reads it; editing an assignment stays on the Assigned Plans page, where
 *    its own card lives, because `⋮ → Edit` is the single entry point into an
 *    Edit mode (#797). The flag is passed straight through to
 *    `AssignedPlanExpandedRow`, which is the one place that decides what it
 *    means.
 *
 * The column headers are the `assigned_plans_page` namespace on both screens,
 * per the ticket's *"the exact section naming should follow the terminology
 * already used by the Financials UI"* — a Member-card copy of them would be the
 * second place deciding what a column is called.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDate, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
import { StatusBadge } from '@/components/StatusBadge';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { DataTable, type Column } from '@/components/DataTable';
import { listMutedCellTextStyle } from '@/components/listChrome';
import { AssignedPlanExpandedRow } from '@/components/assignedPlan/AssignedPlanExpandedRow';
import { displayedEndsAt } from '@/components/assignedPlan/assignedPlanProfile';
import {
  assignedPlanActionKeys, type AssignedPlanActionKey, type AssignedPlanActionRequest,
} from '@/components/assignedPlan/assignedPlanActions';
import { viewBillingEventsPath } from '@/components/assignedPlan/assignedPlanBillingEvents';
import {
  ACTIVE_PLANS_DEFAULT_SORT, sortAssignedPlans, type AssignedPlanSort, type AssignedPlanSortKey,
} from '@/components/assignedPlan/assignedPlanSort';
import { nextSort } from '@/lib/listSort';
import { MemberAvatar } from '@/components/MemberAvatar';
import { PRODUCT_SELECT_THUMBNAIL_SIZE } from '@/app/[locale]/members/AddProductPurchase';
import { assignedPlanImage, type AssignedPlanImage } from '@/components/assignedPlan/assignedPlanImage';
import { AssignedPlanImageViewer } from '@/components/assignedPlan/AssignedPlanImageViewer';

/**
 * #4258: the member-scoped list's column widths, declared once. Active Plans and
 * Past Plans are two instances of this table, and `fixedLayout` lays each one
 * out from these widths alone, so their columns line up vertically whatever
 * their rows hold. The leading chevron column is DataTable's own 44px.
 */
export const MEMBER_PLAN_COLUMN_WIDTHS = {
  plan: '30%',
  relationship: '14%',
  starts_at: '15%',
  ends_at: '15%',
  status: '18%',
  actions: 56,
} as const;

/** Which list this is, and therefore which column identifies a row. */
export type AssignedPlansScope = 'gym' | 'member';

/**
 * One row of the list. `member_name`/`member_nif_nie_passport` are read by the
 * `gym` scope alone, which is why they are optional: a member-scoped payload
 * has no reason to repeat the person the page is already about.
 */
export interface AssignedPlanTableRow {
  id: number;
  plan_name: string | null;
  starts_at: string | null;
  ends_at: string | null;
  /**
   * The date-aware projection of the stored `status`, decided once in SQL
   * (`LIFECYCLE_STATUS_SQL`, api/src/api/user-memberships.ts) so a future-dated
   * assignment cannot read `Pending` on one screen and `Active` on another.
   */
  lifecycle_status: string;
  /** #4073: the stored status, which decides the plan's own `⋮` (gym scope). */
  status?: string;
  /** #4434: a plan added beside its In Cart set's own — never configured, saved or paid on its own. */
  added_to_cart?: boolean | number;
  /** #4073: the Member, for the plan's own *View Billing Events*. */
  member_id?: number | null;
  /** #1191 — present on a member-scoped list. */
  assignment_relationship?: 'primary' | 'linked';
  member_name?: string | null;
  member_nif_nie_passport?: string | null;
  /** #4456 — the catalogue Plan and its images, read by the `member` scope's thumbnail. */
  membership_plan_id?: number | null;
  plan_image_url?: string | null;
  plan_image_thumbnail_url?: string | null;
}

/** starts_at / ends_at are stored calendar days: never moved across a time zone. */
function fmtDate(iso: string, s: GymFormatSettings) {
  return formatGymDateOnly(iso, s);
}

interface Props<T extends AssignedPlanTableRow> {
  rows: T[];
  loading?: boolean;
  loadingText: string;
  emptyText: string;
  /** Re-read the list after the expanded body changed the assignment. */
  onChanged: () => void;
  scope?: AssignedPlansScope;
  /** #1191: the Member whose context the list is — the server withholds Billing Events from a Linked one. */
  viewAsMemberId?: number;
  /** #958: a body expanded somewhere other than the plan's own card reads only. */
  embedded?: boolean;
  /** The `⋮` this screen puts on a row, if any. */
  rowActions?: (row: T, helpers: AssignedPlanRowHelpers) => ContextMenuItem[];
  /** #1533: a row to expand on mount and open in Edit mode (a Draft just created). */
  openInEditId?: number | null;
  /** #3932: the Nutrition Plan Templates header band (Payments → Assigned Plans). */
  referenceHeader?: boolean;
  /**
   * #4206 stage 4: a plan a link asked to show (Home → Merchandise's View) — its row expands, reading
   * only, and the Merchandise grant named is focused inside it.
   */
  focusPlan?: { planId: number; grantId: number | null } | null;
  /**
   * #4258: the order the member-scoped list opens in (its headers sort the rows
   * the page holds, `assignedPlanSort.ts`). Past Plans opens on End Date
   * descending; Active Plans keeps the API's order until a header is clicked.
   */
  defaultSort?: AssignedPlanSort;
}

/** #1725: what a screen's row menu may ask of the table it sits in. */
export interface AssignedPlanRowHelpers {
  /** Expand the row's card and open it in Edit mode (the body's own editor). */
  startEdit: (rowId: number) => void;
}

export function AssignedPlansTable<T extends AssignedPlanTableRow>({
  rows, loading, loadingText, emptyText, onChanged,
  scope = 'gym', embedded = false, rowActions, viewAsMemberId, openInEditId = null, referenceHeader = false,
  focusPlan = null, defaultSort = ACTIVE_PLANS_DEFAULT_SORT,
}: Props<T>) {
  const t = useTranslations('assigned_plans_page');
  const tStatus = useTranslations('status');
  const gymFmt = useGymFormatSettings();
  const locale = useLocale();
  const router = useRouter();
  const { canWrite: canWritePayments, readOnlyTitle } = useModuleAccess('PAYMENTS');
  const focusedRowRef = useRef<number | null>(null);
  const [sort, setSort] = useState<AssignedPlanSort>(defaultSort);
  // #4456: the Plan whose image the standard Plan image modal shows, if any.
  const [imageOf, setImageOf] = useState<AssignedPlanImage | null>(null);
  const sortedRows = useMemo(
    () => (scope === 'member'
      ? sortAssignedPlans(rows, sort, {
        relationship: (value) => t(`relationship_${value}`),
        status: (value) => tStatus(value as never),
      }, locale)
      : rows),
    [rows, sort, scope, t, tStatus, locale],
  );
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set(openInEditId != null ? [openInEditId] : []));

  // #1692: a row opened from outside (a plan just assigned) expands even though
  // the table was already mounted when its id arrived.
  useEffect(() => {
    if (openInEditId == null) return;
    setExpandedIds((prev) => (prev.has(openInEditId) ? prev : new Set(prev).add(openInEditId)));
  }, [openInEditId]);

  // #4206 stage 4: the plan a link focused expands once its row is listed.
  const focusPlanId = focusPlan?.planId ?? null;
  useEffect(() => {
    if (focusPlanId == null || !rows.some((r) => r.id === focusPlanId)) return;
    setExpandedIds((prev) => (prev.has(focusPlanId) ? prev : new Set(prev).add(focusPlanId)));
  }, [focusPlanId, rows]);

  // #1725: the header menu's Edit asks the embedded body to enter Edit mode.
  // A per-row counter (not a flag) so a second request after Done/Cancel works.
  const [editTokens, setEditTokens] = useState<Record<number, number>>({});
  function startEdit(rowId: number) {
    setExpandedIds((prev) => (prev.has(rowId) ? prev : new Set(prev).add(rowId)));
    setEditTokens((prev) => ({ ...prev, [rowId]: (prev[rowId] ?? 0) + 1 }));
  }

  // #4073: an action chosen from a collapsed row's `⋮` opens the row and is
  // performed by its body; `seq` grows so the same action can be asked twice.
  const [actionRequests, setActionRequests] = useState<Record<number, AssignedPlanActionRequest>>({});
  const [editingIds, setEditingIds] = useState<Set<number>>(new Set());
  const seqRef = useRef(0);
  function requestAction(row: T, key: AssignedPlanActionKey) {
    if (key === 'view_billing_events') {
      router.push(viewBillingEventsPath(locale, {
        id: row.id, plan_name: row.plan_name, member_id: row.member_id ?? null, member_name: row.member_name ?? null,
      }));
      return;
    }
    seqRef.current += 1;
    const request: AssignedPlanActionRequest = { key, seq: seqRef.current };
    setExpandedIds((prev) => (prev.has(row.id) ? prev : new Set(prev).add(row.id)));
    setActionRequests((prev) => ({ ...prev, [row.id]: request }));
  }
  function setRowEditing(rowId: number, editing: boolean) {
    setEditingIds((prev) => {
      if (prev.has(rowId) === editing) return prev;
      const next = new Set(prev);
      if (editing) next.add(rowId); else next.delete(rowId);
      return next;
    });
  }

  const PLAN_ACTION_LABELS: Record<AssignedPlanActionKey, string> = {
    edit: 'action_edit',
    details: 'action_details',
    view_billing_events: 'action_view_billing_events',
    save_and_pay: 'action_save_and_pay',
    record_cash_payment: 'action_record_cash_payment',
    send_payment_link: 'action_send_payment_link',
  };
  /** The plan's own `⋮` (gym scope): the same items, labels and gates the body's menu had. */
  function planActionItems(row: T): ContextMenuItem[] {
    const editing = editingIds.has(row.id);
    const write = { disabled: !canWritePayments, title: readOnlyTitle };
    return assignedPlanActionKeys(row.status ?? '', { editing, embedded, addedToCart: !!row.added_to_cart }).map((key) => {
      const label = key === 'edit' && editing ? t('action_done_editing') : t(PLAN_ACTION_LABELS[key] as never);
      const onClick = () => requestAction(row, key);
      switch (key) {
        case 'edit': return { kind: 'edit' as const, label, onClick, ...write };
        case 'details': return { kind: 'details' as const, label, onClick };
        case 'view_billing_events': return { label, onClick };
        default: return { label, onClick, ...write };
      }
    });
  }

  function toggleExpand(row: T) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
      return next;
    });
  }

  // #4340: a secondary value in the Theme's Muted Cell Text, never a literal grey.
  const planCell = (row: T) => <span style={listMutedCellTextStyle}>{row.plan_name ?? '—'}</span>;
  const startsCell = (row: T) => (
    <span style={{ whiteSpace: 'nowrap' }}>{row.starts_at ? fmtDate(row.starts_at, gymFmt) : '—'}</span>
  );
  const endsCell = (row: T) => (
    <span style={{ whiteSpace: 'nowrap' }}>
      {displayedEndsAt(row) ? fmtDate(displayedEndsAt(row)!, gymFmt) : row.lifecycle_status === 'cancelled' ? '—' : t('open_ended')}
    </span>
  );
  const relationshipCell = (row: T) => (
    <span>{row.assignment_relationship ? t(`relationship_${row.assignment_relationship}`) : '—'}</span>
  );
  const statusCell = (row: T) => (
    <StatusBadge status={row.lifecycle_status} label={tStatus(row.lifecycle_status as never)} />
  );
  // #4073: the menu sits in its own cell, and a click on it never reaches the
  // row's expand toggle.
  const actionsCell = (row: T) => (
    <span onClick={(e) => e.stopPropagation()}>
      <ContextMenu
        ariaLabel={t('actions_for', { plan: row.plan_name ?? '' })}
        items={rowActions ? rowActions(row, { startEdit }) : planActionItems(row)}
      />
    </span>
  );

  // #4456: on a Member's list the Plan's circular thumbnail sits left of its name, sized and
  // cropped as the Products tab's (#3021), and opens the standard Plan image modal. A Plan with no
  // image keeps the name alone — no placeholder.
  const memberPlanCell = (row: T) => {
    const image = assignedPlanImage(row);
    const name = <div style={{ fontWeight: 500, minWidth: 0 }}>{row.plan_name ?? '—'}</div>;
    if (!image) return name;
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <button
          type="button"
          data-plan-thumbnail
          aria-label={t('open_plan_image', { plan: row.plan_name ?? '' })}
          onClick={(e) => { e.stopPropagation(); setImageOf(image); }}
          style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', flexShrink: 0, display: 'inline-flex' }}
        >
          <MemberAvatar name={image.name} imageUrl={image.thumbnailUrl} size={PRODUCT_SELECT_THUMBNAIL_SIZE} />
        </button>
        {name}
      </div>
    );
  };

  // Two complete declarations rather than one built conditionally: #1011's gate
  // reads the literal array, and exactly one column of it may say
  // `mobile: 'name'`.
  const gymColumns: Column<T>[] = [
    {
      // #1011: the Member identifies the row on a list of every member's plans.
      header: t('col_member'),
      mobile: 'name',
      title: (row) => row.member_name ?? undefined,
      render: (row) => (
        <>
          <div style={{ fontWeight: 500 }}>{row.member_name ?? '—'}</div>
          <div style={{ fontWeight: 400, ...listMutedCellTextStyle }}>
            {t('label_document')}: {row.member_nif_nie_passport || '—'}
          </div>
        </>
      ),
    },
    { header: t('col_plan'), mobile: 'secondary', render: planCell },
    { header: t('col_starts_at'), mobile: 'secondary', render: startsCell },
    { header: t('col_ends_at'), mobile: 'secondary', render: endsCell },
    { header: t('col_status'), mobile: 'keep', render: statusCell },
    { header: t('col_actions'), mobile: 'actions', render: actionsCell },
  ];

  const memberColumns: Column<T>[] = [
    {
      // Scoped to one Member already, so the Plan is what tells two rows apart.
      header: t('col_plan'),
      mobile: 'name',
      sortKey: 'plan',
      width: MEMBER_PLAN_COLUMN_WIDTHS.plan,
      title: (row) => row.plan_name ?? undefined,
      render: (row) => memberPlanCell(row),
    },
    { header: t('col_relationship'), mobile: 'secondary', sortKey: 'relationship', width: MEMBER_PLAN_COLUMN_WIDTHS.relationship, render: relationshipCell },
    { header: t('col_starts_at'), mobile: 'secondary', sortKey: 'starts_at', width: MEMBER_PLAN_COLUMN_WIDTHS.starts_at, render: startsCell },
    { header: t('col_ends_at'), mobile: 'secondary', sortKey: 'ends_at', width: MEMBER_PLAN_COLUMN_WIDTHS.ends_at, render: endsCell },
    { header: t('col_status'), mobile: 'keep', sortKey: 'status', width: MEMBER_PLAN_COLUMN_WIDTHS.status, render: statusCell },
    { header: '', mobile: 'actions', width: MEMBER_PLAN_COLUMN_WIDTHS.actions, render: actionsCell },
  ];

  return (
    <>
    {scope === 'member' && <AssignedPlanImageViewer image={imageOf} onClose={() => setImageOf(null)} />}
    <DataTable
      columns={scope === 'member' ? memberColumns : gymColumns}
      referenceHeader={referenceHeader}
      rows={sortedRows}
      fixedLayout={scope === 'member'}
      themedCellText
      sort={scope === 'member' ? sort : undefined}
      onSort={scope === 'member' ? (key) => setSort((s) => nextSort(s, key as AssignedPlanSortKey)) : undefined}
      rowKey={(row) => row.id}
      loading={loading}
      loadingText={loadingText}
      emptyText={emptyText}
      expandedRowKeys={expandedIds}
      onToggleExpand={toggleExpand}
      clickRowToExpand
      renderExpanded={(row) => (
        <div
          tabIndex={-1}
          style={{ outline: 'none' }}
          // #1692: bring the card opened from outside into view and focus it.
          ref={row.id === openInEditId ? (el) => {
            if (el && focusedRowRef.current !== row.id) {
              focusedRowRef.current = row.id;
              el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
              el.focus({ preventScroll: true });
            }
          } : undefined}
        >
          <AssignedPlanExpandedRow assignedPlanId={row.id} onChanged={onChanged} embedded={embedded} viewAsMemberId={viewAsMemberId} startEditing={row.id === openInEditId && !row.added_to_cart} editToken={editTokens[row.id] ?? 0}
            actionRequest={actionRequests[row.id] ?? null}
            onEditingChange={(editing) => setRowEditing(row.id, editing)}
            focusGrantId={row.id === focusPlanId ? focusPlan?.grantId ?? null : null} />
        </div>
      )}
    />
    </>
  );
}
