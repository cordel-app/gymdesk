'use client';

import React, { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu } from '@/components/ContextMenu';
import { cardSurfaceStyle, primaryBtnStyle } from '@/components/ui';
import { formControlStyle, formFieldLabelStyle, formValueStyle } from '@/components/formChrome';
import { workoutDayBody, workoutDayLabel, workoutDayOptions, workoutDayValue } from '@/lib/workoutDay';
import { treeEmptyTextStyle, weekdayChipStyle, weekdaySelectStyle } from '@/components/workoutChrome';
import { WorkoutBlockBuilder } from '../workout-templates/WorkoutBlockBuilder';
import { GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import {
  ReadOnlyTranslatedValue, WorkoutTemplateTranslationsModal, useWorkoutTemplateLocales,
} from '../workout-templates/WorkoutTemplateTextFields';
import {
  descriptionInLocale, setDescriptionInLocale, textsFromRow, textsPayload,
  type WorkoutTemplateLocales, type WorkoutTemplateTextField,
} from '../workout-templates/workoutTemplateTranslations';
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor,
  useSensor, useSensors, DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { HierBlock } from '../workout-templates/summaries';
import {
  draftBlockStore, duplicateWorkout, moveWorkout, removeWorkout, updateWorkout, type DraftChange, type Workout,
} from './planWorkoutDraft';

export type { Workout };

/**
 * #4731: the tree writes nothing itself. Without `edit` it reads; with it, every change goes to
 * the edit session's draft, which the card's one Save sends.
 */
export interface PlanWorkoutTreeEdit {
  onChange: (change: DraftChange) => void;
  onAdd: (workoutTemplateId: number, dayValue: string) => void;
  /** An added workout's content is being read. */
  adding: boolean;
}

interface WorkoutTemplateOption { id: number; name: string; display_name?: string | null }

/* ---- PlanWorkoutTree ---- */

export function PlanWorkoutTree({ memberId, workouts, edit = null }: {
  memberId: number;
  workouts: Workout[];
  edit?: PlanWorkoutTreeEdit | null;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const canWrite = edit !== null;
  // #3604 stage 5: the languages the globe editor offers, from this plan's own router.
  const textLocales = useWorkoutTemplateLocales(`/members/${memberId}/training-plans/locales`);

  const [options, setOptions] = useState<WorkoutTemplateOption[]>([]);
  const [addWorkoutId, setAddWorkoutId] = useState('');
  const [addDay, setAddDay] = useState('');
  const [removingWorkout, setRemovingWorkout] = useState<Workout | null>(null);

  // #4731: the Training Plan Templates selector's own list (#4729): the gym's active Workout Templates.
  useEffect(() => {
    if (!canWrite) return;
    apiFetch<WorkoutTemplateOption[]>('/workout-templates?status=active')
      .then(setOptions)
      .catch((err: any) => toast(err.message ?? t('training_plans.error_generic')));
  }, [canWrite]); // eslint-disable-line react-hooks/exhaustive-deps

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function onDragEnd({ active, over }: DragEndEvent) {
    if (over) edit?.onChange(moveWorkout(Number(active.id), Number(over.id)));
  }

  function addWorkout() {
    if (!addWorkoutId) { toast(t('training_plan_templates.tree_error_pick_workout')); return; }
    edit?.onAdd(Number(addWorkoutId), addDay);
    setAddWorkoutId('');
    setAddDay('');
  }

  return (
    <div style={{ padding: '12px 20px 18px' }}>
      {edit && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
          <select
            value={addWorkoutId}
            onChange={(e) => setAddWorkoutId(e.target.value)}
            aria-label={t('training_plan_templates.tree_select_workout')}
            style={addSelectStyle}
          >
            <option value="">{t('training_plan_templates.tree_select_workout')}</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.display_name || o.name}</option>)}
          </select>
          <select
            value={addDay}
            onChange={(e) => setAddDay(e.target.value)}
            aria-label={t('training_plans.workout_day')}
            style={addSelectStyle}
          >
            {workoutDayOptions(t).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <button onClick={addWorkout} disabled={edit.adding} style={primaryBtnStyle()}>
            {edit.adding ? t('training_plans.loading') : t('training_plans.editor_add_workout')}
          </button>
        </div>
      )}

      {workouts.length === 0 ? (
        <p style={{ ...treeEmptyTextStyle, margin: '4px 0' }}>{t('training_plans.editor_no_workouts')}</p>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={workouts.map((w) => w.id)} strategy={verticalListSortingStrategy}>
            {workouts.map((w) => (
              <WorkoutCard
                key={w.id}
                workout={w}
                onChange={edit?.onChange ?? null}
                locales={textLocales}
                onRemove={() => setRemovingWorkout(w)}
              />
            ))}
          </SortableContext>
        </DndContext>
      )}

      <ConfirmDialog open={removingWorkout !== null} message={t('training_plans.editor_confirm_remove_workout')}
        confirmLabel={t('training_plans.editor_remove')} cancelLabel={t('training_plans.cancel')}
        onConfirm={() => { edit?.onChange(removeWorkout(removingWorkout!.id)); setRemovingWorkout(null); }}
        onCancel={() => setRemovingWorkout(null)} />
    </div>
  );
}

/* ---- WorkoutCard ---- */

function WorkoutCard({ workout: w, onChange, locales, onRemove }: {
  workout: Workout;
  /** `null` reads: the card then draws values and no control. */
  onChange: ((change: DraftChange) => void) | null;
  locales: WorkoutTemplateLocales | null;
  onRemove: () => void;
}) {
  const t = useTranslations();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: w.id });
  const viewLocale = useLocale();
  const canWrite = onChange !== null;
  const stored = textsFromRow(w);
  const [openField, setOpenField] = useState<WorkoutTemplateTextField | null>(null);
  const update = (patch: Partial<Workout>) => onChange?.(updateWorkout(w.id, patch));

  const globe = (field: WorkoutTemplateTextField) => locales && (
    <GlobeButton
      label={t('workout_templates.translations_open', {
        field: t(field === 'name' ? 'workout_templates.label_name' : 'workout_templates.label_description'),
      })}
      onClick={() => setOpenField(field)}
    />
  );

  const notesId = `workout-notes-${w.id}`;

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : 1,
    ...cardSurfaceStyle, padding: '10px 14px', marginBottom: 10,
  };

  return (
    <div ref={setNodeRef} style={style}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        {canWrite && (
          <span
            {...attributes}
            {...listeners}
            style={{ cursor: 'grab', color: '#bbb', fontSize: 16, userSelect: 'none', touchAction: 'none' }}
          >
            ⠿
          </span>
        )}
        {/* #971: the same chip in both modes — a `<select>` while editing, the
            value itself while reading, so switching modes does not move the row
            and neither half declares a colour of its own. */}
        {canWrite ? (
          <select
            value={workoutDayValue(w)}
            onChange={(e) => update(workoutDayBody(e.target.value))}
            aria-label={t('training_plans.workout_day')}
            style={weekdaySelectStyle}
          >
            {workoutDayOptions(t).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ) : (
          <span style={weekdayChipStyle}>
            {workoutDayLabel(t, w)}
          </span>
        )}
        {canWrite ? (
          <input
            value={w.name}
            maxLength={200}
            onChange={(e) => update({ name: e.target.value })}
            aria-label={t('training_plans.label_name')}
            style={workoutNameInput}
          />
        ) : (
          <span style={{ fontWeight: 600, fontSize: 15 }}>
            <ReadOnlyTranslatedValue field="name" value={w.display_name || w.name} texts={stored} locales={locales} />
          </span>
        )}
        {canWrite && globe('name')}
        {!canWrite && <span style={{ flex: 1 }} />}
        {canWrite && (
          <ContextMenu ariaLabel={t('training_plans.col_actions')} items={[
            { label: t('training_plans.editor_duplicate'), onClick: () => onChange?.(duplicateWorkout(w.id)) },
            { label: t('training_plans.editor_remove'), onClick: onRemove, danger: true },
          ]} />
        )}
      </div>

      {canWrite ? (
        <div style={{ marginTop: 8, paddingLeft: 26 }}>
          <label htmlFor={notesId} style={formFieldLabelStyle}>{t('training_plans.workout_notes')}</label>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
            <textarea
              id={notesId}
              /* #3604 stage 5: typed in a translated language, the notes are that language's. */
              value={descriptionInLocale(stored, viewLocale, locales)}
              onChange={(e) => update(setDescriptionInLocale(stored, viewLocale, locales, e.target.value))}
              rows={2}
              style={{ ...formControlStyle, resize: 'vertical', flex: 1 }}
            />
            {globe('description')}
          </div>
        </div>
      ) : (w.display_description ?? w.description) ? (
        <div style={{ marginTop: 8 }}>
          <span style={formFieldLabelStyle}>{t('training_plans.workout_notes')}</span>
          <div style={formValueStyle}>
            <ReadOnlyTranslatedValue field="description" value={w.display_description ?? w.description} texts={stored} locales={locales} />
          </div>
        </div>
      ) : null}

      {canWrite && (
        <WorkoutTemplateTranslationsModal
          field={openField}
          texts={stored}
          locales={locales}
          onSave={update}
          onClose={() => setOpenField(null)}
        />
      )}

      <div style={{ marginTop: 12, paddingLeft: canWrite ? 26 : 0 }}>
        <WorkoutBlockBuilder
          workoutKey={w.id}
          store={onChange ? draftBlockStore(w.id, onChange) : undefined}
          blocks={w.blocks ?? NO_BLOCKS}
          canWrite={canWrite}
          onChanged={() => {}}
        />
      </div>
    </div>
  );
}

/** One object, so the builder's copy of the blocks is not reset on every render. */
const NO_BLOCKS: HierBlock[] = [];
const workoutNameInput: React.CSSProperties = {
  ...formControlStyle, width: 'auto', flex: '1 1 220px', minWidth: 0, fontWeight: 600, fontSize: 15,
  padding: '3px 6px', borderRadius: 5,
};
const addSelectStyle: React.CSSProperties = { ...formControlStyle, width: 'auto', maxWidth: '100%' };
