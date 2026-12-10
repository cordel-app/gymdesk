'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor,
  useSensor, useSensors, DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy,
  arrayMove, useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu } from '@/components/ContextMenu';
import { primaryBtnStyle } from '@/components/ui';
import {
  weekdayChipStyle, treeBlockCardStyle, treeDragHandleStyle, treeEmptyTextStyle, treeNestedEmptyTextStyle,
} from '@/components/workoutChrome';
import { inputControlColors } from '@/components/formChrome';
import type { HierBlock } from '../workout-templates/summaries';
import { WorkoutBlockBuilder } from '../workout-templates/WorkoutBlockBuilder';

/* Shapes returned by GET /training-plan-templates/:id/hierarchy */
export type { HierExercise, HierBlock } from '../workout-templates/summaries';
export interface HierWorkout {
  id: number; position: number; scheduled_weekday: number | null;
  workout_template_id: number; workout_template_name: string; blocks: HierBlock[] | null;
}
export interface Hierarchy {
  id: number; name: string; status: string; workouts: HierWorkout[] | null;
}

interface WorkoutTemplateOption { id: number; name: string; display_name?: string | null }

/**
 * #3933: the routes the tree reads and writes. A gym's template edits its own
 * routes and offers the gym's Workout Templates; a Base template (Cordel) edits
 * the platform's and offers the Base Workout Templates. Everything else is one
 * tree for both pages.
 */
export interface TrainingPlanTreeEndpoints {
  /** The template router root: `${templatesRoot}/:id/workouts…`. */
  templatesRoot: string;
  /** The active Workout Templates the add picker offers (an array, or a paginated `{ items }`). */
  workoutOptionsUrl: string;
  /** The Workout Template router root the read-only blocks name. */
  workoutTemplatesRoot: string;
  /** The page `⋮ → Open workout template` navigates to, without the locale. */
  workoutTemplatesPage: string;
}

export const GYM_TREE_ENDPOINTS: TrainingPlanTreeEndpoints = {
  templatesRoot: '/training-plan-templates',
  workoutOptionsUrl: '/workout-templates?status=active',
  workoutTemplatesRoot: '/workout-templates',
  workoutTemplatesPage: '/workout-templates',
};

export const BASE_TREE_ENDPOINTS: TrainingPlanTreeEndpoints = {
  templatesRoot: '/platform/training-plan-templates',
  workoutOptionsUrl: '/platform/workout-templates?status=active&limit=100',
  workoutTemplatesRoot: '/platform/workout-templates',
  workoutTemplatesPage: '/cordel/workout-templates',
};

/** A list route answers an array (gym, unpaginated) or `{ items }` (platform). */
export function workoutOptionsFrom(res: WorkoutTemplateOption[] | { items: WorkoutTemplateOption[] }): WorkoutTemplateOption[] {
  return Array.isArray(res) ? res : res.items ?? [];
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

export function TrainingPlanTree({
  templateId, hierarchy, canWrite, onChanged, endpoints = GYM_TREE_ENDPOINTS,
}: {
  templateId: number;
  hierarchy: Hierarchy;
  canWrite: boolean;
  onChanged: () => Promise<void> | void;
  endpoints?: TrainingPlanTreeEndpoints;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const base = `${endpoints.templatesRoot}/${templateId}/workouts`;

  // Local copy for smooth optimistic drag reordering; resynced whenever the
  // cached hierarchy prop changes (after a branch refetch).
  const [workouts, setWorkouts] = useState<HierWorkout[]>(hierarchy.workouts ?? []);
  useEffect(() => { setWorkouts(hierarchy.workouts ?? []); }, [hierarchy]);

  const [options, setOptions] = useState<WorkoutTemplateOption[]>([]);
  const [addWorkoutId, setAddWorkoutId] = useState('');
  const [addWeekday, setAddWeekday] = useState('');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<HierWorkout | null>(null);

  useEffect(() => {
    if (!canWrite) return;
    apiFetch<WorkoutTemplateOption[] | { items: WorkoutTemplateOption[] }>(endpoints.workoutOptionsUrl)
      .then((res) => setOptions(workoutOptionsFrom(res)))
      .catch((err: any) => toast(err.message ?? t('training_plan_templates.error_generic')));
  }, [canWrite, endpoints.workoutOptionsUrl]);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  async function onDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIndex = workouts.findIndex((w) => w.id === active.id);
    const newIndex = workouts.findIndex((w) => w.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const reordered = arrayMove(workouts, oldIndex, newIndex);
    setWorkouts(reordered);
    try {
      await apiFetch(`${base}/reorder`, { method: 'PUT', body: JSON.stringify({ order: reordered.map((w) => w.id) }) });
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('training_plan_templates.error_generic'));
      await onChanged(); // resync from server on failure
    }
  }

  async function addWorkout() {
    if (!addWorkoutId) { toast(t('training_plan_templates.tree_error_pick_workout')); return; }
    setAdding(true);
    try {
      await apiFetch(base, {
        method: 'POST',
        body: JSON.stringify({
          workout_template_id: parseInt(addWorkoutId, 10),
          scheduled_weekday: addWeekday === '' ? null : parseInt(addWeekday, 10),
        }),
      });
      setAddWorkoutId(''); setAddWeekday('');
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('training_plan_templates.error_generic'));
    } finally {
      setAdding(false);
    }
  }

  async function changeWeekday(link: HierWorkout, value: string) {
    try {
      await apiFetch(`${base}/${link.id}`, {
        method: 'PUT',
        body: JSON.stringify({ scheduled_weekday: value === '' ? null : parseInt(value, 10) }),
      });
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('training_plan_templates.error_generic'));
    }
  }

  async function removeWorkout() {
    if (!removing) return;
    try {
      await apiFetch(`${base}/${removing.id}`, { method: 'DELETE' });
      setRemoving(null);
      await onChanged();
    } catch (err: any) {
      setRemoving(null);
      toast(err.message ?? t('training_plan_templates.error_generic'));
    }
  }

  return (
    <div style={{ padding: '12px 20px 18px 44px' }}>
      {canWrite && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
          <select value={addWorkoutId} onChange={(e) => setAddWorkoutId(e.target.value)} style={selectStyle}>
            <option value="">{t('training_plan_templates.tree_select_workout')}</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.display_name ?? o.name}</option>)}
          </select>
          <select value={addWeekday} onChange={(e) => setAddWeekday(e.target.value)} style={selectStyle}>
            <option value="">{t('training_plan_templates.tree_no_weekday')}</option>
            {WEEKDAYS.map((d) => <option key={d} value={d}>{t(`workouts.weekday_${d}`)}</option>)}
          </select>
          <button onClick={addWorkout} disabled={adding} style={primaryBtnStyle()}>
            {adding ? t('training_plan_templates.saving') : t('training_plan_templates.tree_add_workout')}
          </button>
        </div>
      )}

      {workouts.length === 0 ? (
        <p style={{ ...treeEmptyTextStyle, margin: '4px 0' }}>{t('training_plan_templates.tree_no_workouts')}</p>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={workouts.map((w) => w.id)} strategy={verticalListSortingStrategy}>
            {workouts.map((w) => (
              <WorkoutRow
                key={w.id}
                workout={w}
                canWrite={canWrite}
                onChangeWeekday={(v) => changeWeekday(w, v)}
                onOpenTemplate={() => router.push(`/${locale}${endpoints.workoutTemplatesPage}`)}
                workoutTemplatesRoot={endpoints.workoutTemplatesRoot}
                onRemove={() => setRemoving(w)}
              />
            ))}
          </SortableContext>
        </DndContext>
      )}

      <ConfirmDialog
        open={removing !== null}
        message={t('training_plan_templates.tree_confirm_remove_workout')}
        confirmLabel={t('training_plan_templates.tree_remove_from_plan')}
        cancelLabel={t('training_plan_templates.cancel')}
        onConfirm={removeWorkout}
        onCancel={() => setRemoving(null)}
      />
    </div>
  );
}

function WorkoutRow({
  workout, canWrite, onChangeWeekday, onOpenTemplate, onRemove, workoutTemplatesRoot,
}: {
  workout: HierWorkout;
  workoutTemplatesRoot: string;
  canWrite: boolean;
  onChangeWeekday: (value: string) => void;
  onOpenTemplate: () => void;
  onRemove: () => void;
}) {
  const t = useTranslations();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: workout.id });
  const [editingWeekday, setEditingWeekday] = useState(false);

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
    // #4264 — the tree's themed block card (the app's card surface) rather
    // than a white box with a border colour of its own.
    ...treeBlockCardStyle,
  };

  const blocks = workout.blocks ?? [];

  return (
    <div ref={setNodeRef} style={style}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        {canWrite && (
          <span
            {...attributes}
            {...listeners}
            aria-label={t('training_plan_templates.tree_drag_handle')}
            style={treeDragHandleStyle}
          >
            ⠿
          </span>
        )}
        {editingWeekday && canWrite ? (
          <select
            autoFocus
            defaultValue={workout.scheduled_weekday != null ? String(workout.scheduled_weekday) : ''}
            onChange={(e) => { onChangeWeekday(e.target.value); setEditingWeekday(false); }}
            onBlur={() => setEditingWeekday(false)}
            style={selectStyle}
          >
            <option value="">{t('training_plan_templates.tree_no_weekday')}</option>
            {WEEKDAYS.map((d) => <option key={d} value={d}>{t(`workouts.weekday_${d}`)}</option>)}
          </select>
        ) : (
          <button
            onClick={() => canWrite && setEditingWeekday(true)}
            title={canWrite ? t('training_plan_templates.tree_edit_weekday') : undefined}
            style={{ ...weekdayChipStyle, cursor: canWrite ? 'pointer' : 'default' }}
          >
            🗓 {workout.scheduled_weekday != null ? t(`workouts.weekday_${workout.scheduled_weekday}`) : t('training_plan_templates.tree_no_weekday')}
          </button>
        )}
        <span style={{ fontWeight: 600, fontSize: 15 }}>{workout.workout_template_name}</span>
        <span style={{ flex: 1 }} />
        <ContextMenu
          ariaLabel={t('training_plan_templates.col_actions')}
          items={[
            { label: t('training_plan_templates.tree_open_workout_template'), onClick: onOpenTemplate },
            ...(canWrite ? [{ label: t('training_plan_templates.tree_remove_from_plan'), onClick: onRemove, danger: true }] : []),
          ]}
        />
      </div>

      <div style={{ marginTop: blocks.length ? 10 : 0, paddingLeft: canWrite ? 26 : 0 }}>
        {blocks.length === 0 ? (
          <p style={{ ...treeNestedEmptyTextStyle, fontSize: 13, margin: '2px 0' }}>{t('training_plan_templates.tree_no_blocks')}</p>
        ) : (
          /* #2226: the one shared workout renderer, read-only — the blocks belong to
           * the Workout Template this plan links to, edited from its own page. */
          <WorkoutBlockBuilder
            workoutKey={`tpt-${workout.id}`}
            blocksUrl={`${workoutTemplatesRoot}/${workout.workout_template_id}/blocks`}
            blocks={blocks}
            canWrite={false}
            onChanged={() => {}}
          />
        )}
      </div>
    </div>
  );
}

// #4264 — the Theme's Inputs section (text, border width and radius included),
// not just its border and background.
const selectStyle: React.CSSProperties = {
  ...inputControlColors, padding: '7px 10px', fontSize: 14,
};
// #971: the weekday chip this page used to declare for itself — the same pill
// the Assigned Training Plans card had, both in a lilac (`#eef0ff` /
// `#4b45c6`) no Theme setting reaches — is `workoutChrome`'s.
