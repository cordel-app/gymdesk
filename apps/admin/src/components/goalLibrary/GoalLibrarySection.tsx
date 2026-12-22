'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ContextMenu } from '@/components/ContextMenu';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { CrudModal } from '@/components/CrudModal';
import { DataTable, Column } from '@/components/DataTable';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusToggle } from '@/components/StatusToggle';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { listNameBadgeStyle } from '@/components/listChrome';
import {
  cardSectionLabelStyle, formControlStyle, formErrorStyle, formFieldLabelStyle, formHelpTextStyle,
  formValueStyle, inlineActionsRowStyle, secondaryBtnSmall,
  itemNameTextStyle, itemDescriptionTextStyle, cardMutedTextStyle, mutedTextColor, separatorColor,
} from '@/components/formChrome';
import { cardSurfaceStyle, primaryBtnSmall, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import { displayValue, formatTimestamp } from '@/components/nutritionLibrary/nutritionItemProfile';
import { MemberAvatar } from '@/components/MemberAvatar';
import { CardGrid, CardSquareImage } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import type { ContextMenuItem } from '@/components/ContextMenu';
import { IMAGE_PREVIEW_THUMBNAIL_SIZE } from '@/components/imagePreviewFrame';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import { MemberImageField, MemberImagePreview, memberImagePreviewSrc } from '@/components/MemberImageField';
import { localeLabel } from '@/lib/localeLabels';
import { GoalDetailsModal } from './GoalDetailsModal';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import {
  GOAL_API_ROOTS, GoalFormValues, GoalKind, GoalListResponse, GoalRow, GoalScope,
  emptyGoalForm, formatGoalTarget, goalAvailability, goalFormError,
  goalKindHasWebpImage, goalKindIsTranslated, goalListName,
  goalKindIsGymConfigurable, isMeasurableGoalKind, isSystemGoal, isSystemOriginGoal, toGoalFormValues, toGoalPayload,
  truncateDescription, applyGoalFieldTranslations, goalFieldTranslationValues,
  type GoalTranslatedField, type GoalTranslationSource,
} from './goalProfile';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';

const LIMIT = 20;

/**
 * #947 §3/§4/§6 — one tab of the Nutrition Library's two goal catalogues:
 * its own search, its own list, its own `+ Add` and its own row actions.
 *
 * **One section component for four screens** (two kinds × two libraries), the way
 * one Exercise editor serves a gym's page and the platform's (#806): the kind
 * decides the locale keys and the audit entity type, the scope decides the API
 * root, and nothing here knows an endpoint or decides a permission — `basePath`,
 * `canWrite` and `readOnlyTitle` are the page's (`GOAL_API_ROOTS` is the one place
 * the four roots are written down).
 *
 * The interaction model is the library's, unchanged: **expanding a row reads and
 * `⋮ → Edit` writes** (#797–#800), the inline form is in the row rather than a
 * modal, creation opens the same form body at the top of the list (#805), and
 * `⋮ → Details` carries the audit information plus the View Audit Log link.
 *
 * A **System** row (`gym_id IS NULL`) is read-only in a gym's library — it is
 * administered from Cordel — so it offers Details and nothing else there. On the
 * platform side every row is a System row and every one of them is editable.
 */
export function GoalLibrarySection({
  kind, scope, canWrite, readOnlyTitle, label, ready = true, onAssign,
}: {
  kind: GoalKind;
  scope: GoalScope;
  canWrite: boolean;
  readOnlyTitle?: string;
  /** Resolves a key in the calling page's own namespace (#901). */
  label: (key: string) => string;
  /** False while the page still has no gym context to read with. */
  ready?: boolean;
  /**
   * #1034 §4 — an opt-in `Assign goal to member` item for the row's `⋮`. Omitted
   * means the item is **absent**, which is what keeps Cordel's Base library out
   * of it: a platform goal has no gym whose members it could be assigned to, so
   * the action belongs to the page that has one and not to this component. The
   * section only *opens* it — the modal, its request and its catalogues are the
   * page's, exactly as `basePath` and `canWrite` are (#806).
   */
  onAssign?: (goal: GoalRow) => void;
}) {
  const gymFmt = useGymFormatSettings();
  const basePath = GOAL_API_ROOTS[scope][kind];
  // #1034 §1: asked once, so the column, the read-only field and both halves of
  // the form cannot disagree about whether this kind has a target.
  const measurable = isMeasurableGoalKind(kind);
  // #1181: asked once, so the Status column, the Duplicate and the Activate /
  // Deactivate items cannot disagree about whether this kind is one a gym
  // configures — and only a gym's own library configures anything: the
  // platform list has no gym whose state it could hold.
  const configurable = scope === 'gym' && goalKindIsGymConfigurable(kind);
  // #1623, #1722: the WebP pair and the translated name/description, asked once each so
  // the list, the read-only view and both halves of the form cannot disagree.
  const hasWebpImage = goalKindHasWebpImage(kind);
  const translated = goalKindIsTranslated(kind);
  const tRoot = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const [goals, setGoals] = useState<GoalRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');

  // #1830: the Cards/List switch and its saved choice are Exercises' and
  // Activities' own (#1386, #1531) — one hook, one stored preference.
  const [view, setView] = useExerciseViewMode();

  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [detailGoal, setDetailGoal] = useState<GoalRow | null>(null);
  // #2308: clicking a Nutrition Goal's thumbnail opens its full-size image.
  const [imageGoal, setImageGoal] = useState<GoalRow | null>(null);
  const [deleting, setDeleting] = useState<GoalRow | null>(null);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [availabilitySavingId, setAvailabilitySavingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<GoalFormValues>(emptyGoalForm());
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [newForm, setNewForm] = useState<GoalFormValues>(emptyGoalForm());
  const [newSaving, setNewSaving] = useState(false);
  const [newError, setNewError] = useState<string | null>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  /** The label of a goal — a System slug's locale key, else the stored name. */
  const nameOf = useCallback((goal: GoalRow) => goalListName(goal, kind, label), [kind, label]);

  /**
   * The locales — the API's answer (`GET <root>/locales`), never a list in this
   * component — so the shared translations modal (#4013) shows the base locale
   * and every translatable one the deployment supports.
   */
  const [goalLocales, setGoalLocales] = useState<{ base: string; translatable: string[] } | null>(null);
  // #2332/#4013: the one open translations modal (a field, the values it opened on, what Save does).
  const [tModal, setTModal] = useState<{
    field: GoalTranslatedField; values: Record<string, string>; editable: boolean;
    onSave: (values: Record<string, string>) => void;
  } | null>(null);
  useEffect(() => {
    if (!translated || !ready) return;
    let cancelled = false;
    apiFetch<{ base_locale: string; translatable: string[] }>(`${basePath}/locales`)
      .then((data) => { if (!cancelled) setGoalLocales({ base: data.base_locale, translatable: data.translatable }); })
      .catch(() => { /* the editor then offers the base fields alone */ });
    return () => { cancelled = true; };
  }, [apiFetch, basePath, ready, translated]);

  /**
   * The three labels that name the catalogue rather than the action — the `+ Add`
   * button (§7), the empty state and the delete confirmation — are keyed per kind
   * in the same namespace, so "Add Personal Goal" and "Add Nutrition Goal" are two
   * sentences a translator writes rather than one with a noun interpolated into it.
   */
  const kindLabel = useCallback((key: string) => label(`${kind}_${key}`), [kind, label]);

  useEffect(() => {
    const id = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(id);
  }, [searchInput]);

  useEffect(() => { setOffset(0); }, [search]);

  const load = useCallback(async () => {
    if (!ready) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      params.set('limit', String(LIMIT));
      params.set('offset', String(offset));
      const data = await apiFetch<GoalListResponse>(`${basePath}?${params.toString()}`);
      setGoals(data.items);
      setTotal(data.total);
    } catch (err: any) {
      toast(err.message ?? label('error_generic'));
    } finally { setLoading(false); }
    // `label` and `toast` are deliberately not dependencies: the page hands the
    // label resolver as an inline arrow, so a new identity on every render would
    // make this effect re-run, set state and re-render for ever. Same exclusion
    // the Foods list beside it makes for its own `t`/`toast`.
  }, [apiFetch, basePath, ready, search, offset]);

  useEffect(() => { load(); }, [load]);

  function toggleExpand(id: number) {
    if (editingId === id) return; // never collapse the row being edited
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  /* ── Inline create (#805: the same form body, at the top of the list) ────── */

  function openInlineNew() {
    setNewForm(translated ? { ...emptyGoalForm(), translations: {} } : emptyGoalForm());
    setNewError(null);
    setCreating(true);
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  async function saveInlineNew() {
    const invalid = goalFormError(newForm, kind);
    if (invalid) { setNewError(label(invalid)); return; }
    setNewSaving(true); setNewError(null);
    try {
      await apiFetch(basePath, { method: 'POST', body: JSON.stringify(toGoalPayload(newForm, kind)) });
      setCreating(false);
      load();
    } catch (e: any) {
      // The form stays open with the user's input intact (#800).
      setNewError(e.message ?? label('error_generic'));
    } finally { setNewSaving(false); }
  }

  /**
   * The row the image control just changed, as the API returned it.
   *
   * Patched in place rather than reloading the list: the upload answers with the
   * whole goal, so a second read would buy nothing — and it would also fight the
   * open editor, whose draft is this component's own state. The row carries its
   * new `modified_at`, which is what cache-busts the preview.
   */
  function applyGoalChange(updated: GoalRow) {
    setGoals((prev) => prev.map((row) => (row.id === updated.id ? updated : row)));
  }

  /* ── Inline edit ────────────────────────────────────────────────────────── */

  function openInlineEdit(goal: GoalRow) {
    // Editing happens in the List view only; Edit from a card switches to it and
    // opens that goal's row in edit mode (#1830, as Activities' #1744).
    setView('list');
    setEditingId(goal.id);
    setEditForm(toGoalFormValues(goal));
    setEditError(null);
    // `⋮ → Edit` expands the row it opens, so Cancel reveals the read-only view
    // rather than collapsing the row (#797).
    setExpanded((prev) => new Set(prev).add(goal.id));
  }

  async function saveInlineEdit(goal: GoalRow) {
    const invalid = goalFormError(editForm, kind);
    if (invalid) { setEditError(label(invalid)); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`${basePath}/${goal.id}`, { method: 'PUT', body: JSON.stringify(toGoalPayload(editForm, kind)) });
      setEditingId(null);
      load();
    } catch (e: any) {
      setEditError(e.message ?? label('error_generic'));
    } finally { setEditSaving(false); }
  }

  /* ── Duplicate, Activate / Deactivate (#1181) ───────────────────────────── */

  /** An immediate action (no confirmation): the new gym-owned copy is in the reloaded list. */
  async function duplicate(goal: GoalRow) {
    try {
      await apiFetch(`${basePath}/${goal.id}/duplicate`, { method: 'POST' });
      toast(label('duplicated'));
      load();
    } catch (e: any) {
      toast(e.message ?? label('error_generic'));
    }
  }

  /** #2258: syncs name, description (+ translations) and an absent image from the Base goal. */
  async function resyncWithSystem(goal: GoalRow) {
    try {
      const res = await apiFetch<{ updated?: string[] }>(`${basePath}/${goal.id}/resync-with-system`, { method: 'POST' });
      if (res?.updated?.length) toast(label('resynced'), 'success');
      else toast(label('resync_up_to_date'), 'info');
      load();
    } catch (e: any) {
      toast(e?.body?.code === 'base_unavailable' ? label('resync_base_gone') : (e.message ?? label('error_generic')));
    }
  }

  /**
   * The gym's own availability state for the goal — never the goal's row, and
   * never a soft delete: a System goal deactivated here is still the platform's
   * and still another gym's, and an existing assignment of it stands.
   */
  async function setAvailability(goal: GoalRow, action: 'activate' | 'deactivate') {
    setAvailabilitySavingId(goal.id);
    try {
      const updated = await apiFetch<GoalRow>(`${basePath}/${goal.id}/${action}`, { method: 'POST' });
      applyGoalChange(updated);
      toast(label(action === 'activate' ? 'activated' : 'deactivated'));
    } catch (e: any) {
      toast(e.message ?? label('error_generic'));
    } finally {
      setAvailabilitySavingId(null);
    }
  }

  /**
   * #4257 stage 5 — the gym's availability state as the expanded card's top-right
   * toggle, in place of the `⋮` Activate / Deactivate items. It persists at once
   * through the same two routes in both halves (the goal's Save never carried the
   * state: the per-gym row is the activate/deactivate routes' own), like the
   * Professional Services toggle (#4257 stage 1). Only a configurable library
   * (a gym's Personal Goals) has one.
   */
  function availabilityToggle(goal: GoalRow) {
    if (!configurable) return null;
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <StatusToggle
          tone="theme"
          ariaLabel={label('col_status')}
          options={(['active', 'inactive'] as const).map((s) => ({ value: s, label: label(`status_${s}`) }))}
          value={goalAvailability(goal)}
          onChange={(next) => setAvailability(goal, next === 'active' ? 'activate' : 'deactivate')}
          disabled={!canWrite || availabilitySavingId === goal.id}
          title={!canWrite ? readOnlyTitle : undefined}
        />
      </div>
    );
  }

  const [deleteBlockedCount, setDeleteBlockedCount] = useState<number | null>(null);

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`${basePath}/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      load();
    } catch (e: any) {
      setDeleting(null);
      // #4088 — a goal members hold is refused by the API; say how many in a modal.
      if (e?.body?.code === 'goal_assigned') {
        setDeleteBlockedCount(Number(e.body.assigned_members ?? 0));
        return;
      }
      toast(e.message ?? label('error_generic'));
    }
  }

  /* ── Both halves of one body: the inline form, and the read-only view ───── */

  /** #2332: the globe beside a translatable field — absent for a kind with no translations. */
  function globe(
    field: GoalTranslatedField, source: GoalTranslationSource, editable: boolean,
    onSave: (values: Record<string, string>) => void = () => {},
  ) {
    if (!translated || !goalLocales || goalLocales.translatable.length === 0) return null;
    const { base, translatable } = goalLocales;
    const name = label(field === 'name' ? 'label_name' : 'label_description');
    const title = `${label('label_translations')} — ${name}`;
    return (
      <GlobeButton
        label={title}
        onClick={() => setTModal({
          field, editable, onSave,
          values: goalFieldTranslationValues(field, base, translatable, source),
        })}
      />
    );
  }

  /** #4013: the form after the shared modal's Save for one field. */
  function formWithTranslations(form: GoalFormValues, field: GoalTranslatedField, values: Record<string, string>) {
    if (!goalLocales) return form;
    return applyGoalFieldTranslations(form, field, goalLocales.base, goalLocales.translatable, values);
  }

  function renderInlineForm(
    form: GoalFormValues,
    setForm: (f: GoalFormValues) => void,
    error: string | null,
    saving: boolean,
    onCancel: () => void,
    onSave: () => void,
    saveLabel: string,
    autoFocusRef?: React.RefObject<HTMLInputElement | null>,
    /**
     * The persisted goal this form is editing, or `undefined` while one is being
     * created. The image control needs it: the object key is built from the row's
     * id, which does not exist yet on a create — so that half says to upload it
     * from Edit rather than offering a control that has nowhere to write (the
     * Base Nutrition Library's own answer, #715, and #974's rule about never
     * rendering a control the route would ignore).
     */
    goal?: GoalRow,
  ) {
    return (
      <div style={{ padding: '16px 20px' }}>
        {goal && configurable && <div style={{ marginBottom: 12 }}>{availabilityToggle(goal)}</div>}
        <div style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <label style={formFieldLabelStyle}>{label('label_name')} *</label>
            {globe('name', form, true, (v) => setForm(formWithTranslations(form, 'name', v)))}
          </div>
          <input
            ref={autoFocusRef}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            style={formControlStyle}
            autoFocus={!autoFocusRef}
          />
        </div>
        {/* #1034 §1/§3 — the measurable pair, on one row, in the app's own form
            chrome (§3/§14: no custom styling, no numeric input of its own). Absent
            for a kind that has no such columns rather than disabled, because a
            control whose `PUT` is ignored is the thing #974 forbids. */}
        {measurable && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 12 }}>
            <div>
              <label style={formFieldLabelStyle}>{label('label_target_value')}</label>
              <input
                type="number"
                min={form.target_type === 'relative' ? undefined : 0}
                step="0.01"
                value={form.target_value}
                onChange={(e) => setForm({ ...form, target_value: e.target.value })}
                style={formControlStyle}
              />
              <span style={formHelpTextStyle}>{label('help_target_value')}</span>
            </div>
            <div>
              <label style={formFieldLabelStyle}>{label('label_target_type')}</label>
              <select
                value={form.target_type}
                onChange={(e) => setForm({ ...form, target_type: e.target.value === 'relative' ? 'relative' : 'absolute' })}
                style={formControlStyle}
              >
                <option value="absolute">{label('target_type_absolute')}</option>
                <option value="relative">{label('target_type_relative')}</option>
              </select>
              <span style={formHelpTextStyle}>{label('help_target_type')}</span>
            </div>
            <div>
              <label style={formFieldLabelStyle}>{label('label_target_unit')}</label>
              <input
                value={form.target_unit}
                onChange={(e) => setForm({ ...form, target_unit: e.target.value })}
                placeholder={label('placeholder_target_unit')}
                maxLength={20}
                style={formControlStyle}
              />
            </div>
          </div>
        )}
        {/* #1623, #1722 — a goal's WebP image: the same control a Membership
            Plan uses, acting on the server straight away (`POST`/`DELETE
            <root>/:id/image`), so Save and Cancel neither carry nor undo it. A
            System goal's object lives under `cordel/`, which no gym's bucket gates. */}
        {hasWebpImage && (
          <div style={{ marginBottom: 12 }}>
            <label style={formFieldLabelStyle}>{label('label_image')}</label>
            {goal ? (
              <MemberImageField
                target={{
                  kind: 'immediate',
                  memberId: goal.id,
                  basePath,
                  imageUrl: goal.image_url ?? null,
                  stamp: goal.modified_at,
                  onChanged: (updated) => applyGoalChange({ ...goal, ...(updated as GoalRow) }),
                }}
                requiresGymStorage={scope !== 'platform'}
                disabled={!canWrite}
                disabledTitle={readOnlyTitle}
                label={label}
                // #4664 — the stored image opens the thumbnail's own modal.
                onOpen={() => setImageGoal(goal)}
              />
            ) : (
              <span style={formHelpTextStyle}>{label('image_after_create')}</span>
            )}
          </div>
        )}
        <div style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <label style={formFieldLabelStyle}>{label('label_description')}</label>
            {globe('description', form, true, (v) => setForm(formWithTranslations(form, 'description', v)))}
          </div>
          <textarea
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            rows={3}
            style={{ ...formControlStyle, resize: 'vertical' }}
          />
        </div>
        {error && <p style={formErrorStyle}>{error}</p>}
        <div style={inlineActionsRowStyle}>
          <button type="button" onClick={onCancel} style={secondaryBtnSmall}>{label('cancel')}</button>
          <button type="button" onClick={onSave} disabled={saving} style={primaryBtnSmall()}>
            {saving ? label('saving') : saveLabel}
          </button>
        </div>
      </div>
    );
  }

  function renderReadOnly(goal: GoalRow) {
    return (
      <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        {availabilityToggle(goal)}
        <ReadOnlyField role="name" label={label('label_name')} value={nameOf(goal)} extra={globe('name', goal, false)} />
        {measurable && <ReadOnlyField label={label('label_target')} value={formatGoalTarget(goal)} />}
        {hasWebpImage && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={formFieldLabelStyle}>{label('label_image')}</span>
            <MemberImagePreview
              src={memberImagePreviewSrc(goal.image_url ?? null, goal.modified_at ?? goal.created_at)}
              emptyLabel={label('image_none')}
              size={IMAGE_PREVIEW_THUMBNAIL_SIZE}
              // #4664 — the same modal the List's thumbnail and the card open.
              openLabel={label('image_open')}
              onOpen={() => setImageGoal(goal)}
            />
          </div>
        )}
        <ReadOnlyField
          role="description"
          label={label('label_description')}
          value={displayValue(translated ? (goal.display_description ?? goal.description) : goal.description)}
          extra={globe('description', goal, false)}
          wrap
        />
        <ReadOnlyField
          label={label('ownership')}
          value={isSystemOriginGoal(goal) ? label('ownership_system') : label('ownership_gym')}
        />
      </div>
    );
  }

  /** The row's `⋮` items, one list for the List view's column and the Cards view's header. */
  function menuItemsFor(goal: GoalRow): ContextMenuItem[] {
    // A gym may not edit or delete a System row; Cordel administers those.
    const writable = scope === 'platform' || !isSystemGoal(goal);
    const available = goalAvailability(goal) === 'active';
    return [
            // #1181 — Duplicate first, for a System goal and the gym's own alike:
            // the copy is always a new gym-owned goal. Immediate, no dialog.
            ...(configurable ? [
              { label: label('duplicate'), onClick: () => duplicate(goal), disabled: !canWrite, title: readOnlyTitle },
            ] : []),
            // #4257 stage 5 — Activate / Deactivate left the menu: the gym's
            // availability is the expanded card's top-right toggle.
            // #2258 — only a gym copy of a Base Personal Goal carries the link.
            ...(configurable && goal.base_personal_goal_id ? [
              { label: label('resync_with_system'), onClick: () => resyncWithSystem(goal), disabled: !canWrite, title: readOnlyTitle },
            ] : []),
            ...(writable ? [
              { kind: 'edit' as const, label: label('edit'), onClick: () => openInlineEdit(goal), disabled: !canWrite, title: readOnlyTitle },
            ] : []),
            // #1034 §4 — offered for a System goal as well as the gym's own: a
            // gym may not *edit* a platform row but may certainly assign it,
            // which is the catalogue's own gym-facing visibility rule (#947 §5)
            // and exactly what `POST /member-personal-goals` already accepts.
            // It is not destructive, so it carries no `danger` flag. Since
            // #1181 an inactive goal is not assignable — the server refuses it
            // — so the item is disabled, with the reason, rather than offered.
            ...(onAssign ? [{
              label: label('assign_to_member'),
              onClick: () => onAssign(goal),
              disabled: !canWrite || !available,
              title: !available ? label('inactive_assign_hint') : readOnlyTitle,
            }] : []),
            ...(writable ? [
              { kind: 'delete' as const, label: label('delete'), onClick: () => setDeleting(goal), disabled: !canWrite, title: readOnlyTitle, danger: true },
            ] : []),
            // Details is always last (#802's rule for a page that fixes its order).
            { kind: 'details' as const, label: label('details'), onClick: () => setDetailGoal(goal) },
    ] as ContextMenuItem[];
  }

  const columns: Column<GoalRow>[] = [
    // #1623 — the 256 × 256 thumbnail in lists; #1723 draws it as the app's one
    // circular thumbnail (`MemberAvatar`), a goal with none reads its initial in
    // the same circle.
    ...(hasWebpImage ? [{
      header: label('label_image'),
      width: 64,
      mobile: 'secondary' as const,
      render: (goal: GoalRow) => (
        // #4089 — a Personal Goal's thumbnail opens the same preview a
        // Nutrition Goal's does (#1623): the 1080 × 1080 image above its
        // description. A goal with no image draws no affordance.
        goal.image_url ? (
          <button type="button" onClick={(e) => { e.stopPropagation(); setImageGoal(goal); }}
            aria-label={nameOf(goal)}
            style={{ border: 0, padding: 0, background: 'none', cursor: 'zoom-in', borderRadius: '50%', display: 'inline-flex' }}>
            <MemberAvatar
              name={nameOf(goal)}
              imageUrl={goal.image_thumbnail_url ?? goal.image_url ?? null}
              stamp={goal.modified_at ?? goal.created_at}
              size={40}
            />
          </button>
        ) : (
          <MemberAvatar
            name={nameOf(goal)}
            imageUrl={goal.image_thumbnail_url ?? goal.image_url ?? null}
            stamp={goal.modified_at ?? goal.created_at}
            size={40}
          />
        )
      ),
    }] : []),
    {
      header: label('label_name'),
      mobile: 'name',
      title: (goal) => nameOf(goal),
      render: (goal) => (
        <span>
          <strong>{nameOf(goal)}</strong>
          {/* The quiet pill every list uses for "what kind of row is this" (#724). */}
          {isSystemOriginGoal(goal) && <span style={listNameBadgeStyle}>{label('ownership_system')}</span>}
        </span>
      ),
    },
    // #1181 §3 — the standard entity columns: Name, Description, Target,
    // Created At, Created By, Status, Actions. The description is clipped for
    // the row and whole in the expanded row and in Details; the value stored is
    // never touched.
    {
      header: label('label_description'),
      mobile: 'secondary',
      render: (goal) => (
        <span style={{ fontSize: 13 }} title={(translated ? (goal.display_description ?? goal.description) : goal.description) ?? undefined}>
          {(translated ? (goal.display_description ?? goal.description) : goal.description)
            ? truncateDescription(translated ? (goal.display_description ?? goal.description) : goal.description) : '—'}
        </span>
      ),
    },
    // Declared conditionally rather than rendered as `—` for a kind that has no
    // such column at all: this is not a value a Nutrition Goal is missing, it is
    // a field that kind does not have (`Column.mobile` keeps a *present* column's
    // cell, #1011).
    ...(measurable ? [{
      header: label('col_target'),
      width: 120,
      mobile: 'secondary' as const,
      render: (goal: GoalRow) => <span style={{ fontSize: 13 }}>{formatGoalTarget(goal)}</span>,
    }] : []),
    {
      header: label('created_at'),
      width: 150,
      mobile: 'secondary',
      render: (goal) => <span style={{ fontSize: 13 }}>{formatTimestamp(goal.created_at, gymFmt)}</span>,
    },
    {
      // The actor snapshot, masked for a System row by the API (#799): a gym is
      // shown `—`, never a Cordel employee's name.
      header: label('created_by'),
      width: 150,
      mobile: 'secondary',
      render: (goal) => <span style={{ fontSize: 13 }}>{displayValue(goal.created_by)}</span>,
    },
    {
      // This gym's availability state for a configurable kind (#1181), the
      // row's own lifecycle otherwise — two different axes, and soft deletion
      // is never shown here because a deleted row is not listed.
      header: label('col_status'),
      width: 120,
      mobile: 'keep',
      render: (goal) => {
        const status = configurable ? goalAvailability(goal) : goal.status;
        return <StatusBadge status={status} label={label(`status_${status}`)} />;
      },
    },
    {
      header: '',
      width: 40,
      mobile: 'actions',
      render: (goal) => {
        return <ContextMenu items={menuItemsFor(goal)} />;
      },
    },
  ];

  /**
   * The Cards view (#1830): the same goals as the List, image first, with the
   * Activities card's shape — name and `⋮`, a clamped description, the target and
   * Status, then a Show / Hide all attributes control that opens the list row's
   * own read-only body, so the two views cannot drift. Edit is never drawn here:
   * it switches to the List and opens the row there.
   */
  function renderCard(goal: GoalRow) {
    const isExpanded = expanded.has(goal.id);
    const description = translated ? (goal.display_description ?? goal.description) : goal.description;
    const status = configurable ? goalAvailability(goal) : goal.status;
    return (
      <div key={goal.id} id={`goal-card-${goal.id}`} style={{ ...cardSurfaceStyle, overflow: 'hidden' }}>
        {hasWebpImage && goal.image_url && (
          // #4089 — the card's image opens the same preview the List's thumbnail does.
          <div role="button" tabIndex={0} aria-label={nameOf(goal)} style={{ cursor: 'zoom-in' }}
            onClick={(e) => { e.stopPropagation(); setImageGoal(goal); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setImageGoal(goal); } }}>
            <CardSquareImage
              src={goal.image_url}
              alt={nameOf(goal)}
              version={goal.modified_at ?? goal.created_at}
              placeholder={null}
            />
          </div>
        )}
        <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {hasWebpImage && !goal.image_url && (
              <MemberAvatar name={nameOf(goal)} imageUrl={null} stamp={goal.modified_at ?? goal.created_at} size={40} />
            )}
            <div style={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: 16, overflowWrap: 'anywhere' }}>
              {nameOf(goal)}
              {isSystemOriginGoal(goal) && <span style={listNameBadgeStyle}>{label('ownership_system')}</span>}
            </div>
            <ContextMenu items={menuItemsFor(goal)} ariaLabel={`Actions for ${nameOf(goal)}`} />
          </div>
          <div
            title={description ?? undefined}
            style={{
              fontSize: 13, color: mutedTextColor, display: '-webkit-box', WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical', overflow: 'hidden',
            }}
          >
            {description || '—'}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <StatusBadge status={status} label={label(`status_${status}`)} />
            {measurable && <span style={{ fontSize: 13, color: mutedTextColor }}>{formatGoalTarget(goal)}</span>}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => toggleExpand(goal.id)}
          style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%',
            padding: '10px 16px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13,
            borderTop: `1px solid ${separatorColor}`, color: 'inherit',
          }}
        >
          <span>{isExpanded ? label('hide_all_attributes') : label('show_all_attributes')}</span>
          <span aria-hidden style={{ transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
        </button>
        {isExpanded && renderReadOnly(goal)}
      </div>
    );
  }

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + LIMIT, total);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <FilterBar>
          <FilterField label={label('search')} htmlFor="goal-library-search">
            <input
              id="goal-library-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={label('search_placeholder')}
              style={{ ...filterControlStyle, minWidth: 220 }}
            />
          </FilterField>
        </FilterBar>
        {/* #2151 — the view toggle sits at the right edge, beside the page action. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginLeft: 'auto', marginBottom: 16 }}>
          <ExerciseViewToggle value={view} onChange={setView} />
          <button
            type="button"
            style={readOnlyStyle(primaryBtnStyle(), !canWrite)}
            onClick={openInlineNew}
            disabled={!canWrite || creating}
            title={readOnlyTitle}
          >
            {kindLabel('add')}
          </button>
        </div>
      </div>

      {creating && (
        <div style={{ ...cardSurfaceStyle, overflow: 'hidden', marginBottom: 12 }}>
          <p style={{ ...cardSectionLabelStyle, padding: '12px 20px 0' }}>{kindLabel('add')}</p>
          {renderInlineForm(
            newForm, setNewForm, newError, newSaving,
            () => { setCreating(false); setNewError(null); },
            saveInlineNew, label('create'), newNameRef,
          )}
        </div>
      )}

      {view === 'cards' ? (
        loading ? (
          <p style={cardMutedTextStyle}>{label('loading')}</p>
        ) : goals.length === 0 ? (
          <p style={cardMutedTextStyle}>{kindLabel('empty')}</p>
        ) : (
          <CardGrid>{goals.map(renderCard)}</CardGrid>
        )
      ) : (
      <DataTable
        referenceHeader
        columns={columns}
        rows={goals}
        rowKey={(goal) => goal.id}
        loading={loading}
        loadingText={label('loading')}
        emptyText={kindLabel('empty')}
        renderExpanded={(goal) => (
          editingId === goal.id
            ? renderInlineForm(
              editForm, setEditForm, editError, editSaving,
              () => { setEditingId(null); setEditError(null); },
              () => saveInlineEdit(goal), label('save'), undefined, goal,
            )
            : renderReadOnly(goal)
        )}
        expandedRowKeys={new Set([...expanded, ...(editingId !== null ? [editingId] : [])])}
        onToggleExpand={(goal) => toggleExpand(goal.id)}
      />
      )}

      {total > 0 && (
        <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12 }}>
          <span style={{ fontSize: 13, color: mutedTextColor }}>{pageStart}–{pageEnd} / {total}</span>
          <button type="button" onClick={() => setOffset(Math.max(0, offset - LIMIT))} disabled={offset === 0} style={secondaryBtnSmall}>‹</button>
          <button type="button" onClick={() => setOffset(offset + LIMIT)} disabled={pageEnd >= total} style={secondaryBtnSmall}>›</button>
        </div>
      )}

      <ProfessionalServiceImageModal
        target={imageGoal ? {
          name: nameOf(imageGoal),
          imageUrl: imageGoal.image_url,
          description: translated ? (imageGoal.display_description ?? imageGoal.description) : imageGoal.description,
          version: imageGoal.modified_at ?? imageGoal.created_at,
        } : null}
        onClose={() => setImageGoal(null)}
        closeLabel={label('close')}
        noImageLabel={label('image_none')}
        noDescriptionLabel={label('image_modal_no_description')}
      />

    {tModal && (
      <FieldTranslationsModal
        open
        title={`${label('label_translations')} — ${label(tModal.field === 'name' ? 'label_name' : 'label_description')}`}
        locales={goalLocales
          ? [goalLocales.base, ...goalLocales.translatable].map((code) => ({ code, label: localeLabel(code, (key) => tRoot(key as any)) }))
          : []}
        values={tModal.values}
        multiline={tModal.field === 'description'}
        readOnly={!tModal.editable}
        saveLabel={label('save')}
        cancelLabel={label('cancel')}
        closeLabel={label('close')}
        emptyLabel="—"
        onSave={(v) => { tModal.onSave(v); setTModal(null); }}
        onClose={() => setTModal(null)}
      />
    )}
      {detailGoal && (
        <GoalDetailsModal
          goal={detailGoal}
          kind={kind}
          scope={scope === 'platform' ? 'platform' : 'gym'}
          name={nameOf(detailGoal)}
          label={label}
          onClose={() => setDetailGoal(null)}
        />
      )}

      {deleting && (
        <ConfirmDialog
          open
          message={kindLabel('delete_confirm')}
          confirmLabel={label('delete')}
          cancelLabel={label('cancel')}
          onConfirm={confirmDelete}
          onCancel={() => setDeleting(null)}
        />
      )}

      {deleteBlockedCount !== null && (
        <CrudModal
          open
          title={tRoot('goal_library.delete_blocked_title')}
          hideSave
          cancelLabel={label('close')}
          saveLabel={label('close')}
          onCancel={() => setDeleteBlockedCount(null)}
          onSave={() => setDeleteBlockedCount(null)}
        >
          <p style={{ margin: 0 }}>{tRoot('goal_library.delete_blocked_assigned', { count: deleteBlockedCount })}</p>
        </CrudModal>
      )}
    </div>
  );
}

function ReadOnlyField({ label, value, wrap, extra, role }: { label: string; value: string; wrap?: boolean; extra?: React.ReactNode; role?: 'name' | 'description' }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={formFieldLabelStyle}>{label}{extra}</span>
      {/* `formValueStyle` carries the control's padding and border width, so a value
          sits exactly where its input does when `⋮ → Edit` opens (#929). */}
      <span style={{ ...formValueStyle, ...(role === 'name' ? itemNameTextStyle : role === 'description' ? itemDescriptionTextStyle : {}), ...(wrap ? { whiteSpace: 'pre-wrap' } : {}) }}>{value}</span>
    </div>
  );
}
