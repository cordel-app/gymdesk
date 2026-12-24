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
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu } from '@/components/ContextMenu';
import { primaryBtnStyle } from '@/components/ui';
import { workoutDayLabel, workoutDayOptions, workoutDayValue } from '@/lib/workoutDay';
import {
  weekdayChipStyle, treeBlockCardStyle, treeDragHandleStyle, treeEmptyTextStyle, treeNestedEmptyTextStyle,
} from '@/components/workoutChrome';
import { inputControlColors } from '@/components/formChrome';
import type { HierBlock } from '../workout-templates/summaries';
import { WorkoutBlockBuilder } from '../workout-templates/WorkoutBlockBuilder';
import { moveDraftWorkout, setDraftDay, type DraftWorkout } from './templateWorkoutDraft';

/* Shapes returned by GET /training-plan-templates/:id/hierarchy */
export type { HierExercise, HierBlock } from '../workout-templates/summaries';
export interface HierWorkout {
  id: number; position: number; scheduled_weekday: number | null; numbered_day?: number | null;
  workout_template_id: number; workout_template_name: string; blocks: HierBlock[] | null;
}
export interface Hierarchy {
  id: number; name: string; status: string; workouts: HierWorkout[] | null;
  /** #4728: the days the workouts cover, counted by the API; a template's tree only. */
  num_days?: number;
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

/**
 * #4730: the tree writes nothing itself. Without `edit` it reads; with it, every
 * change goes to the edit session's draft, which the card's one Save sends.
 */
export interface TrainingPlanTreeEdit {
  onChange: (change: (draft: DraftWorkout[]) => DraftWorkout[]) => void;
  onAdd: (workout: { id: number; name: string }, dayValue: string) => void;
}

export function TrainingPlanTree({
  workouts, edit = null, endpoints = GYM_TREE_ENDPOINTS,
}: {
  workouts: DraftWorkout[];
  edit?: TrainingPlanTreeEdit | null;
  endpoints?: TrainingPlanTreeEndpoints;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const canWrite = edit !== null;

  const [options, setOptions] = useState<WorkoutTemplateOption[]>([]);
  const [addWorkoutId, setAddWorkoutId] = useState('');
  const [addWeekday, setAddWeekday] = useState('');
  const [removing, setRemoving] = useState<DraftWorkout | null>(null);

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

  function onDragEnd({ active, over }: DragEndEvent) {
    if (over) edit?.onChange((draft) => moveDraftWorkout(draft, Number(active.id), Number(over.id)));
  }

  function addWorkout() {
    const option = options.find((o) => String(o.id) === addWorkoutId);
    if (!option) { toast(t('training_plan_templates.tree_error_pick_workout')); return; }
    edit?.onAdd(option, addWeekday);
    setAddWorkoutId(''); setAddWeekday('');
  }

  function removeWorkout() {
    if (removing) edit?.onChange((draft) => draft.filter((w) => w.id !== removing.id));
    setRemoving(null);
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
            {workoutDayOptions(t).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <button onClick={addWorkout} style={primaryBtnStyle()}>
            {t('training_plan_templates.tree_add_workout')}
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
                onChangeWeekday={(v) => edit?.onChange((draft) => setDraftDay(draft, w.id, v))}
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
  workout: DraftWorkout;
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
        {canWrite ? (editingWeekday ? (
          <select
            autoFocus
            defaultValue={workoutDayValue(workout)}
            onChange={(e) => { onChangeWeekday(e.target.value); setEditingWeekday(false); }}
            onBlur={() => setEditingWeekday(false)}
            style={selectStyle}
          >
            {workoutDayOptions(t).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ) : (
          <button
            onClick={() => setEditingWeekday(true)}
            title={t('training_plan_templates.tree_edit_weekday')}
            style={{ ...weekdayChipStyle, cursor: 'pointer' }}
          >
            🗓 {workoutDayLabel(t, workout)}
          </button>
        )) : (
          <span style={{ ...weekdayChipStyle, cursor: 'default' }}>🗓 {workoutDayLabel(t, workout)}</span>
        )}
        <span style={{ fontWeight: 600, fontSize: 15 }}>{workout.workout_template_name}</span>
        <span style={{ flex: 1 }} />
        <ContextMenu
          ariaLabel={t('training_plan_templates.col_actions')}
          /* #4730: opening the Workout Template leaves the page, and the draft with it, so Edit mode does not offer it. */
          items={canWrite
            ? [{ label: t('training_plan_templates.tree_remove_from_plan'), onClick: onRemove, danger: true }]
            : [{ label: t('training_plan_templates.tree_open_workout_template'), onClick: onOpenTemplate }]}
        />
      </div>

      <div style={{ marginTop: blocks.length ? 10 : 0, paddingLeft: canWrite ? 26 : 0 }}>
        {blocks.length === 0 ? (
          <p style={{ ...treeNestedEmptyTextStyle, fontSize: 13, margin: '2px 0' }}>
            {t(workout.blocksState === 'loading' ? 'training_plan_templates.loading'
              : workout.blocksState === 'error' ? 'training_plan_templates.tree_blocks_error'
              : 'training_plan_templates.tree_no_blocks')}
          </p>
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
