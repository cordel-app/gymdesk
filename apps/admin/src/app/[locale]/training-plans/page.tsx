'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { formatGymDate, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useGym } from '@/context/GymContext';
import { useModuleAccess, useReadOnlyTitle } from '@/lib/useModuleAccess';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { SaveTrainingPlanDialog, type SavePlanConsequences } from '@/components/SaveTrainingPlanDialog';
import { SupersedePlanDialog, supersedeConflictOf, supersededPlanOf, type SupersededPlan } from '@/components/SupersedePlanDialog';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusToggle } from '@/components/StatusToggle';
import { PLAN_STATUS_TOGGLE_VALUES, planStatusTransition } from './planStatusToggle';
import { StatusFilter } from '@/components/StatusFilter';
import { ACTIVE_DRAFT_STATUS_FILTER } from '@/lib/assignedStatusFilter';
import { ContextMenu } from '@/components/ContextMenu';
import { CrudModal, FormLabel } from '@/components/CrudModal';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { AssignedPlanDateFields } from '@/components/AssignedPlanDateFields';
import { assignedPlanDateTexts } from '@/lib/assignedPlanDates';
import { assignmentName, isEndedTrainingPlan } from '@/lib/assignedTrainingPlanDisplay';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderBandStyle } from '@/components/SortableHeader';
import type { ListSort } from '@/lib/listSort';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, LIST_PADDING_X, type ListGridColumn,
  listCellClasses, listCellStyle, listHeaderCellStyle,
  listRowDividerStyle, listScrollerClass, listSurfaceStyle,
  listTruncatedCellStyle
} from '@/components/listChrome';
import { primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import {
  formActionsRowStyle, formControlStyle, formErrorStyle, formFieldLabelStyle, formValueStyle,
  inputFocusBorderColor, secondaryBtnStyle,
} from '@/components/formChrome';
import { NewTrainingPlanDialog } from './NewTrainingPlanDialog';
import { PlanWorkoutTree, type PlanWorkoutTreeEdit } from './PlanWorkoutTree';
import { draftWorkoutsPayload, type Workout } from './planWorkoutDraft';
import { usePlanWorkoutDraft } from './usePlanWorkoutDraft';
import { WorkoutTemplateTextFields, useWorkoutTemplateLocales } from '../workout-templates/WorkoutTemplateTextFields';
import { EMPTY_TEXTS, textsFromRow, textsPayload, type WorkoutTemplateLocales, type WorkoutTemplateTexts } from '../workout-templates/workoutTemplateTranslations';
import { MemberNotesField } from '@/components/MemberNotesField';
import { EMPTY_MEMBER_NOTES, memberNotesFromRow, memberNotesPayload, type MemberNotesTexts } from '@/lib/memberNotesTranslations';

/* ---- Types ---- */

interface TrainingPlanRow {
  id: number;
  name: string;
  description: string | null;
  status: 'draft' | 'active' | 'expired' | 'completed' | 'cancelled';
  start_date: string;
  end_date: string | null;
  member_id: number;
  member_name: string;
  draft_of_plan_id?: number | null;
  template_id: number | null;
  template_name: string | null;
  created_by: string | null;
  created_at: string;
  modified_at: string | null;
  modified_by: string | null;
  workouts?: Workout[] | null;
  /** #3403: the plan's training days (its workouts). */
  day_count?: number;
  /** #4011 stage 3: the three texts in the caller's language, and every language's. */
  display_name?: string | null;
  display_description?: string | null;
  translations?: Record<string, string> | null;
  description_translations?: Record<string, { description?: string | null }> | null;
  member_notes?: string | null;
  display_member_notes?: string | null;
  member_notes_translations?: Record<string, { member_notes?: string | null }> | null;
}
interface ListResponse { items: TrainingPlanRow[]; total: number; limit: number; offset: number }
interface CreatedByOption { name: string }
interface MemberOption { id: number; name: string }
interface TemplateOption { id: number; name: string }

type SortKey = 'name' | 'member' | 'template' | 'status' | 'start_date' | 'end_date' | 'created_by' | 'created_at' | 'modified_at';

const STATUSES = ['draft', 'active', 'expired', 'completed', 'cancelled'] as const;
const LIMIT = 20;

/* ---- List columns (#724) ----
 *
 * The list header and every plan row are laid out on one grid built from this
 * list, so a column title cannot drift away from the values underneath it. The
 * columns themselves are the ones the page already had: the ticket is a layout
 * change, not a column change. Member and description ride along in the Name
 * column and the end date under the start date, the way Assigned Plans puts a
 * member's document number under their name.
 */

interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `training_plans` namespace. Absent = no title. */
  labelKey?: string;
  /** Selecting the title sorts by this key. Absent = not sortable. */
  sortKey?: SortKey;
  /** Fixed track width in px — also the minimum for the flexible column. */
  width: number;
  /** Set on the one flexible column: it becomes minmax(width, growfr). */
  grow?: number;
}

// #1011 stage 2: `mobile` says what each column is on a phone, in the one
// vocabulary `listChrome` declares. The plan's name is the row's identity;
// the member column is secondary on a phone and is read
// in the expanded card, like the three dates.
const LIST_COLUMNS: ListColumn[] = [
  // The chevron is the row's own affordance rather than a value, so it stays.
  { key: 'expand', width: 20, mobile: 'keep' },
  { key: 'name', labelKey: 'col_name', sortKey: 'name', width: 180, grow: 2, mobile: 'name' },
  { key: 'member', labelKey: 'col_member', sortKey: 'member', width: 160, mobile: 'secondary' },
  // #3403: the Assigned Nutrition Plans list's own columns, in its order.
  { key: 'days', labelKey: 'col_days', width: 80, mobile: 'secondary' },
  { key: 'start_date', labelKey: 'col_start_date', sortKey: 'start_date', width: 120, mobile: 'secondary' },
  { key: 'end_date', labelKey: 'col_end_date', sortKey: 'end_date', width: 120, mobile: 'secondary' },
  // Wide enough for the longest translated title plus its sort arrow.
  { key: 'created_at', labelKey: 'col_created_at', sortKey: 'created_at', width: 120, mobile: 'secondary' },
  { key: 'created_by', labelKey: 'col_created_by', sortKey: 'created_by', width: 140, mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', sortKey: 'status', width: 100, mobile: 'keep' },
  { key: 'actions', width: 44, mobile: 'actions' },
];

/** The mobile class a column's header cell and its row cells share (#1011). */
const CELL_CLASS = listCellClasses(LIST_COLUMNS);

const LIST_COLUMN_GAP = 10;

const LIST_GRID_COLUMNS = LIST_COLUMNS
  .map((c) => (c.grow ? `minmax(${c.width}px, ${c.grow}fr)` : `${c.width}px`))
  .join(' ');

/** Tracks + gaps + a row's horizontal padding: below this the list scrolls. */
const LIST_MIN_WIDTH =
  LIST_COLUMNS.reduce((sum, c) => sum + c.width, 0)
  + LIST_COLUMN_GAP * (LIST_COLUMNS.length - 1)
  + LIST_PADDING_X * 2;

/* ---- Page ---- */

export default function TrainingPlansPage() {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading } = useGym();
  const { toast } = useToast();

  const openPlanId = searchParams.get('open');
  const autoExpandRef = useRef<number | null>(null);

  const [rows, setRows] = useState<TrainingPlanRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);

  // #3868: Active + Draft is the default, shown as the control's selected value.
  const [statusFilter, setStatusFilter] = useState(ACTIVE_DRAFT_STATUS_FILTER);
  const [nameInput, setNameInput] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  const [memberFilter, setMemberFilter] = useState(searchParams.get('member_id') ?? '');
  const [templateFilter, setTemplateFilter] = useState('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [createdByOptions, setCreatedByOptions] = useState<CreatedByOption[]>([]);
  const [memberOptions, setMemberOptions] = useState<MemberOption[]>([]);
  const [templateOptions, setTemplateOptions] = useState<TemplateOption[]>([]);
  const [sortKey, setSortKey] = useState<SortKey>('created_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const [newOpen, setNewOpen] = useState(false);
  const [deleting, setDeleting] = useState<TrainingPlanRow | null>(null);
  const [detailsPlan, setDetailsPlan] = useState<TrainingPlanRow | null>(null);
  const [completingPlan, setCompletingPlan] = useState<TrainingPlanRow | null>(null);
  const [completeEndDate, setCompleteEndDate] = useState('');
  const [completeSaving, setCompleteSaving] = useState(false);

  // Expand/hierarchy state
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [hierarchies, setHierarchies] = useState<Record<number, TrainingPlanRow>>({});
  const [hierLoading, setHierLoading] = useState<Set<number>>(new Set());

  // Inline edit state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EditForm>({ ...EMPTY_TEXTS, ...EMPTY_MEMBER_NOTES, status: 'active', start_date: '', end_date: '' });
  // #4011 stage 3: the languages the globe fields offer.
  const textLocales = useWorkoutTemplateLocales('/training-plans/locales');
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  // #4747: the one dialog of Save on a Draft; it says what activating would complete, so its
  // Save and Activate is the confirmation of that too.
  const [saveChoice, setSaveChoice] = useState<{ row: TrainingPlanRow; consequences: SavePlanConsequences } | null>(null);
  // #3477: the Status toggle's confirmation of an activation that completes no other plan.
  const [activation, setActivation] = useState<TrainingPlanRow | null>(null);
  // #4723: the toggle's Accept / Cancel confirmation, when activating would complete an active plan.
  const [supersede, setSupersede] = useState<{ row: TrainingPlanRow; plan: SupersededPlan } | null>(null);
  const [supersedeError, setSupersedeError] = useState<string | null>(null);
  const [activationBusy, setActivationBusy] = useState(false);
  // #3547: the Draft copy this Edit session created (not resumed) — the one Cancel discards.
  const [createdDraftId, setCreatedDraftId] = useState<number | null>(null);
  // #4731: the plan's workouts while it is edited, sent by the one Save with the fields.
  const workoutDraft = usePlanWorkoutDraft<TrainingPlanRow>({
    onLoaded: (id, plan) => setHierarchies((prev) => ({ ...prev, [id]: plan })),
    onLoadError: () => setEditError(t('training_plans.error_load_workouts')),
    onAddError: (err) => toast(err.message ?? t('training_plans.error_generic')),
  });

  // #613: impersonation-aware; read-only roles see controls disabled.
  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('TRAINING');
  useEffect(() => { if (!gymLoading && !canRead) router.replace(`/${locale}`); }, [gymLoading, canRead]);

  useEffect(() => {
    if (editingId === null) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [editingId]);

  useEffect(() => {
    const id = setTimeout(() => setNameQuery(nameInput.trim()), 300);
    return () => clearTimeout(id);
  }, [nameInput]);

  const load = useCallback(async () => {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (nameQuery) params.set('name', nameQuery);
      if (memberFilter) params.set('member_id', memberFilter);
      if (templateFilter) params.set('template_id', templateFilter);
      if (createdByFilter) params.set('created_by', createdByFilter);
      params.set('sort', sortKey);
      params.set('dir', sortDir);
      params.set('limit', String(LIMIT));
      params.set('offset', String(offset));
      const res = await apiFetch<ListResponse>(`/training-plans?${params.toString()}`);
      setRows(res.items);
      setTotal(res.total);
    } catch (err: any) {
      toast(err.message ?? t('training_plans.error_generic'));
    } finally {
      setLoading(false);
    }
  }, [activeGymId, statusFilter, nameQuery, memberFilter, templateFilter, createdByFilter, sortKey, sortDir, offset]);

  useEffect(() => { if (!gymLoading) load(); }, [gymLoading, load]);
  useEffect(() => { setOffset(0); }, [statusFilter, nameQuery, memberFilter, templateFilter, createdByFilter, sortKey, sortDir]);

  useEffect(() => {
    if (!activeGymId || gymLoading) return;
    apiFetch<CreatedByOption[]>('/training-plans/created-by-options').then(setCreatedByOptions).catch(() => {});
    apiFetch<MemberOption[]>('/members').then(setMemberOptions).catch(() => {});
    apiFetch<{ items: TemplateOption[] }>('/training-plan-templates?limit=100')
      .then((r) => setTemplateOptions(r.items)).catch(() => {});
  }, [activeGymId, gymLoading]);

  useEffect(() => {
    if (!openPlanId || loading || rows.length === 0) return;
    const id = parseInt(openPlanId, 10);
    if (isNaN(id) || autoExpandRef.current === id) return;
    const row = rows.find((r) => r.id === id);
    if (!row) return;
    autoExpandRef.current = id;
    if (!isEndedTrainingPlan(row.status)) {
      beginEdit(row);
    } else if (!expanded.has(row.id)) {
      setExpanded((prev) => { const next = new Set(prev); next.add(row.id); return next; });
      loadHierarchy(row.id);
    }
    setTimeout(() => {
      document.querySelector(`[data-plan-id="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 150);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, openPlanId, loading]);

  function guardUnsaved(action: () => void) {
    if (editingId !== null) setPendingAction(() => action);
    else action();
  }

  async function loadHierarchy(id: number) {
    if (hierarchies[id] || hierLoading.has(id)) return;
    setHierLoading((prev) => new Set(prev).add(id));
    try {
      const plan = await apiFetch<TrainingPlanRow>(`/training-plans/${id}`);
      setHierarchies((prev) => ({ ...prev, [id]: plan }));
    } catch (err: any) {
      toast(err.message ?? t('training_plans.error_generic'));
    } finally {
      setHierLoading((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  }

  const refetchHierarchy = useCallback(async (id: number) => {
    try {
      const plan = await apiFetch<TrainingPlanRow>(`/training-plans/${id}`);
      setHierarchies((prev) => ({ ...prev, [id]: plan }));
    } catch (err: any) {
      toast(err.message ?? t('training_plans.error_generic'));
    }
  }, [apiFetch]);

  function toggleExpand(row: TrainingPlanRow) {
    const isExpanded = expanded.has(row.id);
    if (isExpanded && editingId === row.id) {
      guardUnsaved(() => {
        cancelEdit();
        setExpanded((prev) => { const next = new Set(prev); next.delete(row.id); return next; });
      });
      return;
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
      return next;
    });
    if (!isExpanded) loadHierarchy(row.id);
  }

  function startEdit(row: TrainingPlanRow) {
    setEditingId(row.id);
    setEditForm({
      ...textsFromRow(row),
      ...memberNotesFromRow(row),
      status: row.status, // #3477/#4022: never sent; changed only through the card's Status toggle
      start_date: (row.start_date ?? '').slice(0, 10),
      end_date: row.end_date ? row.end_date.slice(0, 10) : '',
    });
    setEditError(null);
    setExpanded((prev) => new Set(prev).add(row.id));
    workoutDraft.begin(row.id);
  }

  /** Back to the read-only card. Nothing of the session was written unless Save wrote it. */
  function endEdit() {
    workoutDraft.end();
    setEditingId(null);
    setCreatedDraftId(null);
    setEditForm({ ...EMPTY_TEXTS, ...EMPTY_MEMBER_NOTES, status: 'active', start_date: '', end_date: '' });
    setEditError(null);
  }

  // #1969: Edit on an active plan works on a Draft copy; the original is untouched until Save.
  // #3409: a plan that started today comes back as itself (no draft_of_plan_id), so it is edited
  // in place: Save is the ordinary PUT with no confirmation and Cancel deletes nothing.
  // #3547: Edit on a Completed plan creates (or resumes) a Draft copy the same way; the Completed
  // plan is never edited itself.
  async function beginEdit(row: TrainingPlanRow) {
    if (row.status !== 'active' && !isEndedTrainingPlan(row.status)) { startEdit(row); return; }
    try {
      const draft = await apiFetch<TrainingPlanRow & { draft_created?: boolean }>(`/members/${row.member_id}/training-plans/${row.id}/edit-draft`, { method: 'POST' });
      setCreatedDraftId(draft.draft_created ? draft.id : null);
      await load();
      startEdit({ ...draft, member_name: row.member_name, template_name: row.template_name });
    } catch (err: any) {
      toast(err.message ?? t('training_plans.error_generic'));
    }
  }

  function cancelEdit() {
    if (workoutDraft.isFrozen()) return;
    // #1969: Cancel on the version Draft this Edit created discards it; the original stays as it
    // was. #4731: a Draft that already existed when Edit was clicked is kept as it was then, since
    // only a Save ever writes to it. #4666: each is first offered to the API, which hard-deletes
    // it (with its audit entries) when it still equals the plan it was opened from.
    const draftRow = rows.find((r) => r.id === editingId);
    const discard = draftRow !== undefined && draftRow.id === createdDraftId;
    if (draftRow?.draft_of_plan_id) {
      const base = `/members/${draftRow.member_id}/training-plans/${draftRow.id}`;
      apiFetch<{ discarded: boolean }>(`${base}/discard-draft`, { method: 'POST' })
        .then(async (result) => {
          if (!result?.discarded && discard) await apiFetch(base, { method: 'DELETE' });
          if (result?.discarded || discard) {
            setExpanded((prev) => { const next = new Set(prev); next.delete(draftRow.id); return next; });
            load();
          }
        })
        .catch((err: any) => toast(err.message ?? t('training_plans.error_generic')));
    }
    endEdit();
  }

  /** What activating the Draft would do, as the API sees it now. */
  async function loadConsequences(row: TrainingPlanRow): Promise<SavePlanConsequences> {
    const preview = await apiFetch<{ current_plan: { id: number; name: string } | null; active_count: number; version_draft: boolean }>(
      `/members/${row.member_id}/training-plans/${row.id}/activation`);
    return { supersedes: supersededPlanOf(preview), versionDraft: preview.version_draft };
  }

  // #3477: the Status toggle goes straight to the supersede confirmation when activating completes a plan.
  async function openActivation(row: TrainingPlanRow) {
    try {
      const { supersedes } = await loadConsequences(row);
      if (supersedes) openSupersede(row, supersedes);
      else setActivation(row);
    } catch (err: any) {
      toast(err.message ?? t('training_plans.error_generic'));
    }
  }

  function openSupersede(row: TrainingPlanRow, plan: SupersededPlan) {
    setSupersedeError(null);
    setSupersede({ row, plan });
  }

  /** The one write of an edit session: the fields and the whole workout tree, stored together or not at all. */
  async function putEdit(row: TrainingPlanRow) {
    workoutDraft.freeze(true);
    try {
      // #3477: the status is never sent — it changes only through Activate / Complete.
      // A version draft (#1969) keeps the plan's dates, so only its texts and workouts go.
      await apiFetch(`/members/${row.member_id}/training-plans/${row.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          // #4011 stage 3: the three texts go with every language, from a form seeded with them.
          ...textsPayload(editForm),
          ...memberNotesPayload(editForm),
          workouts: draftWorkoutsPayload(workoutDraft.workouts!),
          ...(row.draft_of_plan_id ? {} : {
            // #4723: a Draft starts on the day it is activated, so it has no start date to edit.
            ...(row.status === 'draft' ? {} : { start_date: editForm.start_date || null }),
            end_date: editForm.end_date || null,
          }),
        }),
      });
    } finally {
      workoutDraft.freeze(false);
    }
  }

  /** Why a save was refused; nothing of it was stored and the draft is still on screen. */
  function saveErrorText(err: any): string {
    const key = SAVE_ERROR_KEYS[err?.body?.code as string];
    return key ? t(`training_plans.${key}`) : err?.message ?? t('training_plans.error_generic');
  }

  // Save on an Active plan: the changes are persisted and the plan keeps its status.
  // #3477, #4747: Save on a Draft asks first, in one dialog — Cancel, Save Draft or Save and Activate.
  async function saveEdit() {
    if (!editForm.name.trim()) { setEditError(t('training_plans.error_required')); return; }
    if (workoutDraft.workouts === null) return;
    if (workoutDraft.workouts.some((w) => !w.name.trim())) { setEditError(t('training_plans.error_workout_name_required')); return; }
    const row = rows.find((r) => r.id === editingId)!;
    setEditSaving(true); setEditError(null);
    if (row.status === 'draft') {
      workoutDraft.freeze(true); // the session cannot end or change under the dialog being opened
      try {
        setSaveChoice({ row, consequences: await loadConsequences(row) });
      } catch (err: any) {
        setEditError(saveErrorText(err));
      } finally {
        workoutDraft.freeze(false);
        setEditSaving(false);
      }
      return;
    }
    try {
      await putEdit(row);
      endEdit();
      load();
      refetchHierarchy(row.id);
    } catch (err: any) {
      setEditError(saveErrorText(err));
    } finally {
      setEditSaving(false);
    }
  }

  // #3477: Save Draft from the Save dialog — the changes are persisted, the plan stays a Draft and
  // (#4731) the card goes back to reading. Nothing is activated.
  async function saveDraftFromDialog() {
    if (!saveChoice) return;
    const { row } = saveChoice;
    setActivationBusy(true);
    try {
      await putEdit(row);
      endEdit();
      toast(t('training_plans.draft_saved'), 'success');
      load();
      refetchHierarchy(row.id);
    } catch (err: any) {
      setEditError(saveErrorText(err));
    } finally {
      setSaveChoice(null);
      setActivationBusy(false);
    }
  }

  // The one activation request. Without `confirm` the API refuses one that would complete an
  // active plan (#4723), so no flow here can supersede without the confirmation.
  async function activatePlan(row: TrainingPlanRow, confirm: boolean) {
    const result = await apiFetch(
      `/members/${row.member_id}/training-plans/${row.id}/activate`,
      { method: 'POST', body: JSON.stringify({ confirm }) }) as { id: number; updated_in_place?: boolean } | null;
    // #3870: a version Draft that changed only metadata updated the plan in place and was discarded.
    if (result?.updated_in_place) toast(t('training_plans.updated_in_place'), 'success');
    load();
    refetchHierarchy(result?.updated_in_place ? result.id : row.id);
  }

  // #4747: Save and Activate — the changes are saved first, so they stay in the Draft whatever is
  // answered next. The dialog named the plan it replaces, so the activation goes confirmed; when it
  // named none, it goes unconfirmed, and a plan activated meanwhile is reported, not replaced.
  // #4731: the save ends the edit session, so what follows is reported apart.
  async function saveAndActivateFromDialog() {
    if (!saveChoice) return;
    const { row, consequences } = saveChoice;
    setActivationBusy(true);
    try {
      try {
        await putEdit(row);
      } catch (err: any) {
        setEditError(saveErrorText(err));
        return;
      }
      endEdit();
      refetchHierarchy(row.id);
      await activatePlan(row, consequences.supersedes !== null);
    } catch (err: any) {
      const plan = supersedeConflictOf(err);
      toast(plan
        ? t('training_plans.saved_not_activated', { name: plan.name })
        : err.message ?? t('training_plans.error_generic'));
      load();
    } finally {
      setSaveChoice(null);
      setActivationBusy(false);
    }
  }

  async function confirmActivation() {
    if (!activation) return;
    setActivationBusy(true);
    try {
      await activatePlan(activation, false);
    } catch (err: any) {
      const plan = supersedeConflictOf(err);
      if (plan) openSupersede(activation, plan);
      else toast(err.message ?? t('training_plans.error_generic'));
      load();
    } finally {
      setActivation(null);
      setActivationBusy(false);
    }
  }

  async function acceptSupersede() {
    if (!supersede) return;
    setActivationBusy(true); setSupersedeError(null);
    try {
      await activatePlan(supersede.row, true);
      setSupersede(null);
    } catch (err: any) {
      setSupersedeError(err.message ?? t('training_plans.error_generic'));
    } finally {
      setActivationBusy(false);
    }
  }

  async function handleDuplicate(row: TrainingPlanRow) {
    try {
      await apiFetch(`/members/${row.member_id}/training-plans/${row.id}/duplicate`, { method: 'POST' });
      toast(t('training_plan_templates.duplicated'), 'success');
      load();
    } catch (err: any) {
      toast(err.message ?? t('training_plans.error_generic'));
    }
  }

  async function handleComplete() {
    if (!completingPlan) return;
    setCompleteSaving(true);
    try {
      await apiFetch(`/members/${completingPlan.member_id}/training-plans/${completingPlan.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({ end_date: completeEndDate || null }),
      });
      setCompletingPlan(null);
      load();
    } catch (err: any) {
      toast(err.message ?? t('training_plans.error_generic'));
    } finally {
      setCompleteSaving(false);
    }
  }

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/members/${deleting.member_id}/training-plans/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null); load();
    } catch (err: any) {
      setDeleting(null); toast(err.message ?? t('training_plans.error_generic'));
    }
  }

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir(key === 'created_at' || key === 'modified_at' || key === 'start_date' || key === 'end_date' ? 'desc' : 'asc'); }
  }

  if (gymLoading || !canRead) return null;

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + LIMIT, total);

  // #3932: the shared sortable header (#3697) reads the page's own sort state.
  const listSort: ListSort<SortKey> = { key: sortKey, direction: sortDir };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{t('training_plans.title')}</h1>
        <button onClick={() => guardUnsaved(() => setNewOpen(true))} disabled={!canWrite} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)}>{t('training_plans.new_plan')}</button>
      </div>

      {/* Filters — the same labelled bar Assigned Plans uses (#724). Same five
          filters as before, same behaviour; each one now carries its label. */}
      <FilterBar>
        <FilterField label={t('training_plans.filter_label_name')} htmlFor="tp-filter-name">
          <input
            id="tp-filter-name"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder={t('training_plans.filter_name')}
            style={{ ...filterControlStyle, minWidth: 180 }}
          />
        </FilterField>
        <FilterField label={t('training_plans.filter_label_member')} htmlFor="tp-filter-member">
          <select id="tp-filter-member" value={memberFilter} onChange={(e) => setMemberFilter(e.target.value)} style={filterControlStyle}>
            <option value="">{t('training_plans.filter_member_all')}</option>
            {memberOptions.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </FilterField>
        <FilterField label={t('training_plans.filter_label_source')} htmlFor="tp-filter-source">
          <select id="tp-filter-source" value={templateFilter} onChange={(e) => setTemplateFilter(e.target.value)} style={filterControlStyle}>
            <option value="">{t('training_plans.filter_template_all')}</option>
            <option value="custom">{t('training_plans.custom')}</option>
            {templateOptions.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </FilterField>
        <FilterField label={t('training_plans.filter_label_author')} htmlFor="tp-filter-author">
          <select id="tp-filter-author" value={createdByFilter} onChange={(e) => setCreatedByFilter(e.target.value)} style={filterControlStyle}>
            <option value="">{t('training_plans.filter_created_by_all')}</option>
            {createdByOptions.map((o) => <option key={o.name} value={o.name}>{o.name}</option>)}
          </select>
        </FilterField>
        <FilterField label={t('training_plans.filter_label_status')} htmlFor="tp-filter-status">
          <StatusFilter id="tp-filter-status" value={statusFilter} onChange={setStatusFilter}
            options={[{ value: ACTIVE_DRAFT_STATUS_FILTER, label: t('status.active_draft') }, ...STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))]} allLabel={t('status.all')}
            style={filterControlStyle} />
        </FilterField>
      </FilterBar>

      {loading ? (
        <p style={{ color: '#888' }}>{t('training_plans.loading')}</p>
      ) : rows.length === 0 ? (
        <p style={{ color: '#888' }}>{t('training_plans.empty')}</p>
      ) : (
        /* The header band and the rows are one list surface (#724): they share
           LIST_GRID_COLUMNS and scroll together, so they cannot fall out of
           line, and a narrow viewport scrolls the list instead of the page. */
        <div style={listSurfaceStyle}>
          <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
            <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
              <div className={LIST_GRID_ROW_CLASS} style={colHeaderStyle}>
                {LIST_COLUMNS.map((col) => (
                  <div
                    key={col.key}
                    className={CELL_CLASS[col.key]}
                    style={cellStyle}
                    role="columnheader"
                    aria-sort={headerAriaSort(listSort, col.sortKey)}
                  >
                    {col.labelKey
                      ? <SortableHeaderLabel label={t(`training_plans.${col.labelKey}`)} sortKey={col.sortKey} sort={listSort} onSort={toggleSort} />
                      : null}
                  </div>
                ))}
              </div>

              {rows.map((row) => (
                <PlanCard
                  key={row.id}
                  row={row}
                  expanded={expanded.has(row.id)}
                  editing={editingId === row.id}
                  editForm={editForm}
                  textLocales={textLocales}
                  editError={editError}
                  editSaving={editSaving}
                  draftWorkouts={workoutDraft.workouts}
                  treeEdit={{ onChange: workoutDraft.change, onAdd: workoutDraft.add, adding: workoutDraft.adding }}
                  hierarchy={hierarchies[row.id] ?? null}
                  hierLoading={hierLoading.has(row.id)}
                  canWrite={!!canWrite}
                  locale={locale}
                  t={t}
                  onToggleExpand={() => guardUnsaved(() => toggleExpand(row))}
                  onEdit={() => guardUnsaved(() => beginEdit(row))}
                  onDetails={() => guardUnsaved(() => setDetailsPlan(row))}
                  onDuplicate={() => guardUnsaved(() => handleDuplicate(row))}
                  onActivate={() => guardUnsaved(() => openActivation(row))}
                  onComplete={() => guardUnsaved(() => { setCompletingPlan(row); setCompleteEndDate(new Date().toISOString().slice(0, 10)); })}
                  onDelete={() => guardUnsaved(() => setDeleting(row))}
                  onEditFormChange={(next) => { if (!workoutDraft.isFrozen()) setEditForm(next); }}
                  onSave={saveEdit}
                  onCancel={cancelEdit}
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {total > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12, marginTop: 16 }}>
          <span style={{ color: '#666', fontSize: 14 }}>{pageStart}–{pageEnd} / {total}</span>
          <button onClick={() => setOffset(Math.max(0, offset - LIMIT))} disabled={offset === 0} style={pagerStyle(offset === 0)}>‹</button>
          <button onClick={() => setOffset(offset + LIMIT)} disabled={pageEnd >= total} style={pagerStyle(pageEnd >= total)}>›</button>
        </div>
      )}

      <NewTrainingPlanDialog
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onCreated={() => { setNewOpen(false); load(); }}
      />

      <ConfirmDialog open={deleting !== null} message={t('training_plans.confirm_delete')}
        confirmLabel={t('training_plans.delete')} cancelLabel={t('training_plans.cancel')}
        onConfirm={handleDelete} onCancel={() => setDeleting(null)} />

      <ConfirmDialog
        open={activation !== null}
        title={t('training_plans.activate_title')}
        message={t('training_plans.activate_confirm')}
        confirmLabel={t('training_plans.activate')}
        cancelLabel={t('training_plans.cancel')}
        onConfirm={confirmActivation}
        onCancel={() => setActivation(null)}
        busy={activationBusy}
        tone="primary"
      />

      <SaveTrainingPlanDialog
        consequences={saveChoice?.consequences ?? null}
        busy={activationBusy}
        onSaveDraft={saveDraftFromDialog}
        onActivate={saveAndActivateFromDialog}
        onCancel={() => setSaveChoice(null)}
      />

      <SupersedePlanDialog
        plan={supersede?.plan ?? null}
        busy={activationBusy}
        error={supersedeError}
        onAccept={acceptSupersede}
        onCancel={() => { setSupersede(null); setSupersedeError(null); }}
      />

      <ConfirmDialog
        open={pendingAction !== null}
        message={t('training_plans.unsaved_changes')}
        confirmLabel={t('training_plans.unsaved_discard')}
        cancelLabel={t('training_plans.cancel')}
        onConfirm={() => { const a = pendingAction!; setPendingAction(null); cancelEdit(); a(); }}
        onCancel={() => setPendingAction(null)}
      />

      {/* Complete dialog */}
      {completingPlan && (
        <CrudModal
          open
          title={t('training_plans.complete_dialog_title')}
          error={null}
          saving={completeSaving}
          cancelLabel={t('training_plans.cancel')}
          saveLabel={completeSaving ? t('training_plans.saving') : t('training_plans.complete_confirm_btn')}
          onCancel={() => setCompletingPlan(null)}
          onSave={handleComplete}
        >
          <p style={{ margin: '0 0 16px', fontSize: 14, lineHeight: 1.5, color: '#555' }}>
            {t('training_plans.confirm_complete')}
          </p>
          <FormLabel>{t('training_plans.complete_end_date_label')}</FormLabel>
          <input
            type="date"
            value={completeEndDate}
            onChange={(e) => setCompleteEndDate(e.target.value)}
            style={modalInputStyle}
          />
        </CrudModal>
      )}

      {/* Details dialog */}
      {detailsPlan && (
        <DetailsDialog plan={detailsPlan} locale={locale} t={t} onClose={() => setDetailsPlan(null)} />
      )}
    </div>
  );
}

/* ---- PlanCard ---- */

/** The API's refusal codes of `PUT …/training-plans/:planId` with a sentence of their own. */
const SAVE_ERROR_KEYS: Record<string, string> = {
  workouts_changed: 'error_workouts_changed',
  workout_not_assignable: 'error_workout_not_assignable',
  exercise_not_available: 'error_exercise_not_available',
  too_many_exercises: 'error_too_many_exercises',
};

type EditForm = WorkoutTemplateTexts & MemberNotesTexts & { status: string; start_date: string; end_date: string };

function PlanCard({
  row, expanded, editing, editForm, textLocales, editError, editSaving, draftWorkouts, treeEdit,
  hierarchy, hierLoading, canWrite, locale, t,
  onToggleExpand, onEdit, onDetails, onDuplicate, onActivate, onComplete, onDelete,
  onEditFormChange, onSave, onCancel,
}: {
  row: TrainingPlanRow;
  expanded: boolean;
  editing: boolean;
  editForm: EditForm;
  /** #4011 stage 3: the languages the globe fields offer; `null` renders no globe. */
  textLocales: WorkoutTemplateLocales | null;
  editError: string | null;
  editSaving: boolean;
  /** #4731: the workouts of the edit session, `null` until they are read; the card being edited shows them. */
  draftWorkouts: Workout[] | null;
  treeEdit: PlanWorkoutTreeEdit;
  hierarchy: TrainingPlanRow | null;
  hierLoading: boolean;
  canWrite: boolean;
  locale: string;
  t: ReturnType<typeof useTranslations>;
  onToggleExpand: () => void;
  onEdit: () => void;
  onDetails: () => void;
  onDuplicate: () => void;
  onActivate: () => void;
  onComplete: () => void;
  onDelete: () => void;
  onEditFormChange: (f: EditForm) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const gymFmt = useGymFormatSettings();
  const dates = assignedPlanDateTexts(row, gymFmt, t('training_plans.open_ended'));
  const isCompleted = isEndedTrainingPlan(row.status);
  const listedName = assignmentName(row.name);
  const toggle = editing ? undefined : onToggleExpand;
  const workouts = editing ? draftWorkouts : hierarchy && (hierarchy.workouts ?? []);
  // A version draft (#1969) keeps the plan's dates.
  const editsDates = editing && !row.draft_of_plan_id;
  /** `fixed` is a date Edit cannot change, shown as text. */
  const dateField = (field: 'start_date' | 'end_date', label: string, fixed: string | null = null) => (
    <label style={{ display: 'block' }}>
      <span style={formFieldLabelStyle}>{label}</span>
      {fixed !== null ? <span style={{ ...formValueStyle, display: 'block' }}>{fixed}</span> : (
        <input type="date" value={editForm[field]} style={formControlStyle}
          onChange={(e) => onEditFormChange({ ...editForm, [field]: e.target.value })} />
      )}
    </label>
  );

  const roTitle = useReadOnlyTitle(canWrite);
  const menuItems = [
    // #3547: Edit on a Completed plan opens a Draft copy; the Completed plan stays read-only.
    { kind: 'edit' as const, label: t('training_plan_templates.edit'), onClick: onEdit, disabled: !canWrite, title: roTitle },
    { kind: 'details' as const, label: t('training_plans.details'), onClick: onDetails },
    { label: t('training_plans.duplicate'), onClick: onDuplicate, disabled: !canWrite, title: roTitle },
    { kind: 'delete' as const, label: t('training_plans.delete'), onClick: onDelete, danger: true, disabled: !canWrite, title: roTitle },
  ];

  // #4022: the expanded card's one Status control, top-right — Draft · Active · Completed in
  // the Theme's toggle colours. It replaces `⋮ → Activate` / `⋮ → Complete` and moves only
  // through those two existing flows (their confirmations unchanged); every other option is
  // disabled, since the lifecycle is one-way. #4731: it is an action of its own, not a field of
  // the edit session, so it waits until the session is saved or cancelled.
  const statusToggleRow = (
    <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '0 16px 12px' }}>
      <StatusToggle
        tone="theme"
        ariaLabel={t('training_plans.label_status')}
        title={roTitle}
        disabled={!canWrite || editing}
        options={PLAN_STATUS_TOGGLE_VALUES.map((s) => {
          const reachable = s === row.status || planStatusTransition(row.status, s) !== null;
          return { value: s, label: t(`status.${s}`), disabled: !reachable, title: reachable ? undefined : t('training_plans.status_toggle_unavailable') };
        })}
        value={row.status}
        onChange={(next) => {
          const move = planStatusTransition(row.status, next);
          if (move === 'activate') onActivate();
          else if (move === 'complete') onComplete();
        }}
      />
    </div>
  );

  return (
    <div data-plan-id={row.id} style={rowContainerStyle(editing)}>
      {/* One cell per LIST_COLUMNS entry, same order. #4731: the same row in both modes, but while
          editing it neither collapses nor offers `⋮`: Save and Cancel are the ways out. */}
      <div onClick={toggle} className={LIST_GRID_ROW_CLASS} style={editing ? { ...headerRowStyle, cursor: 'default' } : headerRowStyle}
        role={editing ? undefined : 'button'} tabIndex={editing ? undefined : 0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') toggle?.(); }}>
        <span className={CELL_CLASS.expand} style={{ ...cellStyle, fontSize: 12, color: '#aaa', userSelect: 'none' }}>{expanded ? '▼' : '▶'}</span>
        <div className={CELL_CLASS.name} style={cellStyle} title={listedName}>
          <div style={nameCellStyle}>{listedName}</div>
          {(row.display_description ?? row.description) && <div style={subCellStyle}>{row.display_description ?? row.description}</div>}
        </div>
        <div className={CELL_CLASS.member} style={cellStyle} title={row.member_name}>
          <div style={nameCellStyle}>{row.member_name || '—'}</div>
        </div>
        <div className={CELL_CLASS.days} style={{ ...cellStyle, ...dateCellStyle }}>
          {row.day_count != null ? t('training_plans.day_count', { count: Number(row.day_count) }) : '—'}
        </div>
        <div className={CELL_CLASS.start_date} style={{ ...cellStyle, ...dateCellStyle }}>{dates.start}</div>
        <div className={CELL_CLASS.end_date} style={{ ...cellStyle, ...dateCellStyle }}>{dates.end}</div>
        <div className={CELL_CLASS.created_at} style={{ ...cellStyle, ...dateCellStyle }}>{formatDate(row.created_at, gymFmt)}</div>
        <div className={CELL_CLASS.created_by} style={cellStyle} title={row.created_by ?? undefined}>
          <div style={nameCellStyle}>{row.created_by ?? '—'}</div>
        </div>
        <div className={CELL_CLASS.status} style={badgeCellStyle}>
          <StatusBadge status={row.status} label={row.status} />
        </div>
        <div className={CELL_CLASS.actions} style={actionsCellStyle} onClick={(e) => e.stopPropagation()}>
          {!editing && <ContextMenu ariaLabel={t('training_plans.col_actions')} items={menuItems} />}
        </div>
      </div>

      {expanded && statusToggleRow}

      {/* Expanded content, on the card's own surface; Edit puts its controls where the values were. */}
      {expanded && (
        <div style={listRowDividerStyle}>
          {editsDates ? (
            <div style={editDatesStyle}>
              {dateField('start_date', t('training_plans.label_start_date'), row.status === 'draft' ? dates.start : null)}
              {dateField('end_date', t('training_plans.label_end_date'))}
            </div>
          ) : (
            <AssignedPlanDateFields
              startLabel={t('training_plans.label_start_date')}
              endLabel={t('training_plans.label_end_date')}
              start={dates.start}
              end={dates.end}
            />
          )}
          {isCompleted && (
            <div style={{ padding: '8px 20px', fontSize: 13, color: '#888' }}>
              {t('training_plans.completed_read_only')}
            </div>
          )}
          {editing && (
            <div style={editFieldsStyle}>
              {/* #4011 stage 3: Name and Description with the globe, the Workout Template fields. */}
              <WorkoutTemplateTextFields
                texts={editForm}
                onChange={(next) => onEditFormChange({ ...editForm, ...next })}
                locales={textLocales}
                autoFocus
                multilineDescription
              />
              <MemberNotesField
                texts={editForm}
                onChange={(next) => onEditFormChange({ ...editForm, ...next })}
                locales={textLocales}
                label={t('training_plans.label_member_notes')}
              />
            </div>
          )}
          {workouts ? (
            /* #971 §4/§5: expanding reads, `⋮ → Edit` writes: only Edit mode hands the tree its controls. */
            <PlanWorkoutTree
              memberId={row.member_id}
              workouts={workouts}
              edit={canWrite && editing && !isCompleted ? treeEdit : null}
            />
          ) : (editing ? !editError : hierLoading) && (
            <p style={{ color: '#888', fontSize: 14, padding: '12px 20px', margin: 0 }}>
              {t('training_plans.loading')}
            </p>
          )}
        </div>
      )}

      {/* #4731: the card's one Save and one Cancel, at its very bottom. */}
      {editing && (
        <div style={{ padding: '0 20px 14px' }}>
          {editError && <p role="alert" style={formErrorStyle}>{editError}</p>}
          <div style={formActionsRowStyle}>
            <button onClick={onCancel} disabled={editSaving} style={secondaryBtnStyle}>{t('training_plans.cancel')}</button>
            {/* #3477: on a Draft, Save opens the Cancel / Save Draft / Save and Activate dialog;
                on an Active plan it saves. */}
            <button onClick={onSave} disabled={editSaving || !draftWorkouts || treeEdit.adding} style={primaryBtnStyle()}>
              {editSaving ? t('training_plans.saving') : t('training_plans.save_changes')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---- DetailsDialog ---- */

function DetailsDialog({ plan, locale, t, onClose }: {
  plan: TrainingPlanRow;
  locale: string;
  t: ReturnType<typeof useTranslations>;
  onClose: () => void;
}) {
  const gymFmt = useGymFormatSettings();
  return (
    <CrudModal
      open
      title={t('training_plans.details_dialog_title')}
      error={null}
      saving={false}
      cancelLabel={t('training_plans.cancel')}
      saveLabel=""
      extraFooter={<ViewAuditLogButton entityType="training_plan" entityId={plan.id} onNavigate={onClose} />}
      onCancel={onClose}
      onSave={onClose}
      hideSave
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <DetailRow label={t('training_plans.label_name')} value={assignmentName(plan.name)} />
        <DetailRow label={t('training_plans.label_description')} value={plan.description ?? '—'} />
        <DetailRow label={t('training_plans.label_member')} value={plan.member_name} />
        <DetailRow label={t('training_plans.label_source')} value={plan.template_name ?? t('training_plans.custom')} />
        <DetailRow label={t('training_plans.col_status')} value={<StatusBadge status={plan.status} label={plan.status} />} />
        <hr style={{ border: 'none', borderTop: '1px solid #eee', margin: '4px 0' }} />
        <DetailRow label={t('training_plans.label_start_date')} value={formatDay(plan.start_date, gymFmt)} />
        <DetailRow label={t('training_plans.label_end_date')} value={plan.end_date ? formatDay(plan.end_date, gymFmt) : t('training_plans.open_ended')} />
        <hr style={{ border: 'none', borderTop: '1px solid #eee', margin: '4px 0' }} />
        <DetailRow label={t('training_plans.label_created_by')} value={plan.created_by ?? '—'} />
        <DetailRow label={t('training_plans.label_created_at')} value={formatDate(plan.created_at, gymFmt)} />
        {plan.modified_at && (
          <>
            <DetailRow label={t('training_plans.label_modified_by')} value={plan.modified_by ?? '—'} />
            <DetailRow label={t('training_plans.label_modified_at')} value={formatDate(plan.modified_at, gymFmt)} />
          </>
        )}
      </div>
    </CrudModal>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <span style={{ color: '#888', fontSize: 13.5, width: 140, flexShrink: 0 }}>{label}</span>
      <span style={{ fontSize: 13.5 }}>{value}</span>
    </div>
  );
}

/* ---- Helpers & Styles ---- */

// #1246: the gym's own date format. `start_date`/`end_date` are calendar dates
// (never moved across a time zone); `created_at`/`modified_at` are instants.
function formatDay(value: string, settings: GymFormatSettings): string {
  return formatGymDateOnly(value, settings);
}

function formatDate(value: string, settings: GymFormatSettings): string {
  return formatGymDate(value, settings);
}

/** One column, so the Name has the card's whole width; it may shrink on a phone. */
const editFieldsStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12, padding: '10px 20px',
};
const editDatesStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 240px))', gap: 12, padding: '10px 20px',
};
const modalInputStyle: React.CSSProperties = { ...formControlStyle, padding: '10px 12px', fontSize: 15 };
const pagerStyle = (disabled: boolean): React.CSSProperties => ({
  background: '#fff', border: '1px solid #ccc', borderRadius: 6, padding: '4px 12px',
  cursor: disabled ? 'default' : 'pointer', color: disabled ? '#bbb' : '#333', fontSize: 16,
});

// The grid the column headers and every plan row share (#724).
const listGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center',
  gap: LIST_COLUMN_GAP,
};
// #3932: the Nutrition Plan Templates header band — its type and hairline
// (`sortableHeaderBandStyle`) over this list's own grid and cell insets.
const colHeaderStyle: React.CSSProperties = {
  ...listGridStyle, padding: listHeaderCellStyle.padding, ...sortableHeaderBandStyle,
};
/** A plan's own band inside the list surface, divided from the one above it. */
const rowContainerStyle = (editing: boolean): React.CSSProperties => ({
  ...listRowDividerStyle,
  // #4731: Edit mode is the emphasized outline of the Nutrition Plan Templates card, and nothing
  // else. Drawn as an inset outline because a border would shift every column by its width.
  ...(editing ? { outline: `1.5px solid ${inputFocusBorderColor}`, outlineOffset: '-1.5px' } : {}),
});
const headerRowStyle: React.CSSProperties = {
  ...listGridStyle, ...listCellStyle, cursor: 'pointer', userSelect: 'none',
};
/** Keeps an over-long value inside its track instead of widening the row. */
const cellStyle: React.CSSProperties = listTruncatedCellStyle;
/** Badges size themselves, so this cell only needs to not stretch them. */
const badgeCellStyle: React.CSSProperties = {
  minWidth: 0, display: 'flex', alignItems: 'center',
};
const actionsCellStyle: React.CSSProperties = {
  minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
};
const nameCellStyle: React.CSSProperties = {
  ...cellStyle, fontWeight: 600, fontSize: 15,
};
/** The secondary line under a value (member + description, the end date). */
const subCellStyle: React.CSSProperties = {
  ...cellStyle, fontSize: 12, color: '#6b7280',
};
const dateCellStyle: React.CSSProperties = {
  fontSize: 13, color: '#666', whiteSpace: 'nowrap',
};
