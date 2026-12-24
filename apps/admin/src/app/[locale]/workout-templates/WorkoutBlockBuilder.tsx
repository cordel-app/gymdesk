'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useTranslations } from 'next-intl';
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
import { ExerciseMediaThumbnails } from '@/components/ExerciseMediaThumbnails';
import { ExerciseInfoModal } from '@/components/exercises/ExerciseInfoModal';
import {
  treeAddBtnStyle, treeBlockCardStyle, treeCellInputStyle,
  treeControlLabelStyle, treeControlUnitStyle, treeDragHandleStyle, treeDraftRemoveBtnStyle,
  treeHeaderInputStyle, treeHeaderSelectStyle, treeNestedEmptyTextStyle, treeRowDragHandleStyle,
  treeSeparatorTextStyle, treeSummaryTextStyle, treeTableStyle, treeTdStyle, treeThStyle, treeEmptyTextStyle,
} from '@/components/workoutChrome';
import { HierBlock, HierExercise } from './summaries';
import type { ExerciseOption, ExerciseValues, WorkoutBlockStore } from './blockStore';
import { ExerciseCombobox } from '@/components/ExerciseCombobox';
import {
  BLOCK_TYPES, BLOCK_TYPE_MAX_EXERCISES,
  blockConfigInput, blockConfigPatch, getBlockConfig, resultUnitAfterTypeChange, resultUnitsFor,
} from './blockFieldConfig';

/**
 * #4731: where the builder's changes go. By default each one is a request to the block routes
 * under `blocksUrl`; the Assigned Training Plan editor hands in a store over its unsaved draft
 * instead (`planWorkoutDraft.ts`), so nothing is written until its one Save.
 */
function restBlockStore(apiFetch: ReturnType<typeof useApiClient>['apiFetch'], blocksUrl: string): WorkoutBlockStore {
  const send = (path: string, method: string, body?: unknown) =>
    apiFetch(`${blocksUrl}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return {
    addBlock: () => send('', 'POST', { type: 'Standard' }),
    updateBlock: (block, patch) => send(`/${block.id}`, 'PUT', {
      name: block.name, description: block.description,
      type: block.type,
      rounds: block.rounds, duration_seconds: block.duration_seconds,
      work_seconds: block.work_seconds, rest_seconds: block.rest_seconds,
      is_optional: block.is_optional, notes: block.notes,
      result_unit: block.result_unit ?? null,
      ...patch,
    }),
    duplicateBlock: (blockId) => send(`/${blockId}/duplicate`, 'POST'),
    deleteBlock: (blockId) => send(`/${blockId}`, 'DELETE'),
    reorderBlocks: (order) => send('/reorder', 'PUT', { order }),
    addExercise: (blockId, values) => send(`/${blockId}/exercises`, 'POST', values),
    updateExercise: (blockId, exId, values) => send(`/${blockId}/exercises/${exId}`, 'PUT', values),
    duplicateExercise: (blockId, exId) => send(`/${blockId}/exercises/${exId}/duplicate`, 'POST'),
    deleteExercise: (blockId, exId) => send(`/${blockId}/exercises/${exId}`, 'DELETE'),
    reorderExercises: (blockId, order) => send(`/${blockId}/exercises/reorder`, 'PUT', { order }),
    moveExercise: (blockId, exId, targetBlockId) =>
      send(`/${blockId}/exercises/${exId}/move`, 'PUT', { target_block_id: targetBlockId }),
  };
}

// DnD ID helpers — workoutKey scopes IDs to avoid collisions between concurrent builder instances
const mkBlockId = (key: string | number, blockId: number) => `wbb:${key}:block:${blockId}`;
const mkExId = (key: string | number, blockId: number, exId: number) => `wbb:${key}:ex:${blockId}:${exId}`;

/**
 * #2226: the builder normally owns its DndContext and its own id scheme. The
 * Workout Templates page instead drags blocks *between* templates inside one
 * page-level DndContext, with ids `block:<tpl>:<id>` / `ex:<tpl>:<block>:<id>`
 * — the 'page' scheme. It is a mode of this one renderer, not a second one.
 */
export type WorkoutDragScheme = 'builder' | 'page';
const DragSchemeContext = React.createContext<WorkoutDragScheme>('builder');
const useBlockDragId = () => {
  const scheme = React.useContext(DragSchemeContext);
  return (key: string | number, blockId: number) =>
    scheme === 'page' ? `block:${key}:${blockId}` : mkBlockId(key, blockId);
};
const useExDragId = () => {
  const scheme = React.useContext(DragSchemeContext);
  return (key: string | number, blockId: number, exId: number) =>
    scheme === 'page' ? `ex:${key}:${blockId}:${exId}` : mkExId(key, blockId, exId);
};

/**
 * #3485: whether a block and an exercise offer `⋮ → Duplicate`. Cordel's Base
 * Workout Templates have no duplicate routes, so their builder offers none.
 */
const DuplicatesContext = React.createContext<boolean>(true);

/* ---- Block row ---- */
function BlockRow({ workoutKey, store, block, canWrite, exercises, onDuplicate, onDelete, onDeleteExercise, onChanged }: {
  workoutKey: string | number;
  store: WorkoutBlockStore;
  block: HierBlock;
  canWrite: boolean;
  exercises: ExerciseOption[];
  onDuplicate: () => void;
  onDelete: () => void;
  onDeleteExercise: (ex: HierExercise) => void;
  onChanged: () => void | Promise<void>;
}) {
  const blockDragId = useBlockDragId();
  const t = useTranslations();
  const allowDuplicate = React.useContext(DuplicatesContext);
  const { toast } = useToast();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: blockDragId(workoutKey, block.id),
  });

  const [name, setName] = useState(block.name ?? '');
  const [type, setType] = useState(block.type);
  // #672: one configuration input, chosen by block type (Rounds / Minutes / Intervals).
  const [configInput, setConfigInput] = useState(() => blockConfigInput(block));

  useEffect(() => { setName(block.name ?? ''); }, [block.name]);
  useEffect(() => { setType(block.type); }, [block.type]);
  useEffect(() => {
    setConfigInput(blockConfigInput(block));
  }, [block.type, block.rounds, block.duration_seconds]);

  const blockExercises = block.exercises ?? [];
  const maxEx = BLOCK_TYPE_MAX_EXERCISES[type];
  const atLimit = maxEx !== null && blockExercises.length >= maxEx;

  async function patchBlock(patch: Partial<HierBlock>) {
    try {
      await store.updateBlock(block, patch);
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('workout_template_blocks.error_generic'));
    }
  }

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
    ...treeBlockCardStyle,
  };

  const config = getBlockConfig(type);
  const resultUnits = resultUnitsFor(type);
  const savedConfig = getBlockConfig(block.type);

  return (
    <div ref={setNodeRef} style={style}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {canWrite && (
          <span
            {...attributes}
            {...listeners}
            aria-label={t('workout_templates.tree_drag_handle')}
            style={treeDragHandleStyle}
          >
            ⠿
          </span>
        )}

        {canWrite ? (
          <>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => patchBlock({ name: name.trim() || null })}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              placeholder={t(`workout_template_blocks.type_${type.toLowerCase()}`)}
              style={treeHeaderInputStyle}
            />
            <select
              value={type}
              onChange={(e) => {
                const newType = e.target.value;
                setType(newType);
                patchBlock({ type: newType, result_unit: resultUnitAfterTypeChange(block.result_unit, newType) });
              }}
              style={treeHeaderSelectStyle}
            >
              {BLOCK_TYPES.map((ty) => (
                <option key={ty} value={ty}>{t(`workout_template_blocks.type_${ty.toLowerCase()}`)}</option>
              ))}
            </select>
            {config && (
              <>
                <span style={treeSeparatorTextStyle}>•</span>
                <input
                  type="number"
                  min="1"
                  value={configInput}
                  onChange={(e) => setConfigInput(e.target.value)}
                  onBlur={() => patchBlock(blockConfigPatch(config, configInput))}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                  placeholder="—"
                  style={{ ...treeHeaderInputStyle, width: 56, textAlign: 'center' }}
                />
                <span style={treeControlLabelStyle}>{t(config.labelKey)}</span>
              </>
            )}
            {resultUnits.length > 0 && (
              <>
                <span style={treeSeparatorTextStyle}>•</span>
                <span style={treeControlLabelStyle}>{t('workout_template_blocks.result_unit_label')}</span>
                <select
                  aria-label={t('workout_template_blocks.result_unit_label')}
                  value={block.result_unit && resultUnits.includes(block.result_unit) ? block.result_unit : ''}
                  onChange={(e) => patchBlock({ result_unit: e.target.value || null })}
                  style={treeHeaderSelectStyle}
                >
                  <option value="">{t('workout_template_blocks.result_unit_none')}</option>
                  {resultUnits.map((u) => (
                    <option key={u} value={u}>{t(`workout_template_blocks.result_unit_${u}`)}</option>
                  ))}
                </select>
              </>
            )}
          </>
        ) : (
          <span style={{ fontWeight: 600, fontSize: 14 }}>
            {block.name || t(`workout_template_blocks.type_${block.type.toLowerCase()}`)}
            {savedConfig && blockConfigInput(block) !== '' && (
              <span style={treeSummaryTextStyle}>
                {t(`workout_template_blocks.type_${block.type.toLowerCase()}`)} • {t(savedConfig.summaryKey, { n: blockConfigInput(block) })}
              </span>
            )}
            {block.result_unit && resultUnitsFor(block.type).includes(block.result_unit) && (
              <span style={treeSummaryTextStyle}>
                {t('workout_template_blocks.result_unit_label')}: {t(`workout_template_blocks.result_unit_${block.result_unit}`)}
              </span>
            )}
          </span>
        )}

        <span style={{ flex: 1 }} />

        {canWrite && (
          <ContextMenu
            ariaLabel={t('workout_templates.col_actions')}
            items={[
              ...(allowDuplicate ? [{ label: t('workout_template_blocks.duplicate'), onClick: onDuplicate }] : []),
              { kind: 'delete' as const, label: t('workout_template_blocks.delete'), onClick: onDelete, danger: true },
            ]}
          />
        )}
      </div>

      <div style={{ marginTop: 8, paddingLeft: canWrite ? 26 : 0 }}>
        <ExerciseTable
          workoutKey={workoutKey}
          store={store}
          block={block}
          canWrite={canWrite}
          exercises={exercises}
          atLimit={atLimit}
          onDeleteExercise={onDeleteExercise}
          onChanged={onChanged}
        />
      </div>
    </div>
  );
}

/* ---- Exercise table ---- */
function ExerciseTable({ workoutKey, store, block, canWrite, exercises, atLimit, onDeleteExercise, onChanged }: {
  workoutKey: string | number;
  store: WorkoutBlockStore;
  block: HierBlock;
  canWrite: boolean;
  exercises: ExerciseOption[];
  atLimit: boolean;
  onDeleteExercise: (ex: HierExercise) => void;
  onChanged: () => void | Promise<void>;
}) {
  const exDragId = useExDragId();
  const t = useTranslations();
  const { toast } = useToast();
  const blockExercises = block.exercises ?? [];
  const [pendingRows, setPendingRows] = useState<number[]>([]);

  async function commitPending(key: number, opt: ExerciseOption) {
    setPendingRows((prev) => prev.filter((k) => k !== key));
    try {
      await store.addExercise(block.id, {
        exercise_id: opt.id,
        sets: opt.sets_default ?? null,
        min_reps: opt.min_reps_default ?? null,
        max_reps: opt.max_reps_default ?? null,
        rest_seconds: opt.rest_default_seconds ?? null,
      }, opt);
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('block_exercises.error_generic'));
    }
  }

  async function duplicateExercise(ex: HierExercise) {
    try {
      await store.duplicateExercise(block.id, ex.id);
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('block_exercises.error_generic'));
    }
  }

  if (blockExercises.length === 0 && pendingRows.length === 0) {
    return (
      <>
        <p style={treeNestedEmptyTextStyle}>{t('workout_templates.tree_no_exercises')}</p>
        {canWrite && !atLimit && (
          <button onClick={() => setPendingRows((p) => [...p, Date.now()])} style={treeAddBtnStyle}>
            {t('workout_templates.tree_add_exercise')}
          </button>
        )}
      </>
    );
  }

  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={treeTableStyle}>
        <thead>
          <tr>
            {canWrite && <th style={treeThStyle} />}
            <th style={{ ...treeThStyle, minWidth: 180 }}>{t('block_exercises.col_exercise')}</th>
            <th style={{ ...treeThStyle, width: 64 }}>{t('block_exercises.col_sets')}</th>
            <th style={{ ...treeThStyle, width: 90 }}>{t('block_exercises.col_target')}</th>
            <th style={{ ...treeThStyle, width: 56 }}>{t('block_exercises.col_unit')}</th>
            <th style={{ ...treeThStyle, width: 80 }}>{t('block_exercises.col_rest_min')}</th>
            {/* #720: media column — header stays empty, the thumbnails label themselves. */}
            <th style={{ ...treeThStyle, width: 72 }} />
            {canWrite && <th style={treeThStyle} />}
          </tr>
        </thead>
        <tbody>
          <SortableContext
            items={blockExercises.map((ex) => exDragId(workoutKey, block.id, ex.id))}
            strategy={verticalListSortingStrategy}
          >
            {blockExercises.map((ex) => (
              <ExerciseRow
                key={ex.id}
                workoutKey={workoutKey}
                store={store}
                block={block}
                exercise={ex}
                canWrite={canWrite}
                exercises={exercises}
                onDelete={() => onDeleteExercise(ex)}
                onDuplicate={() => duplicateExercise(ex)}
                onChanged={onChanged}
              />
            ))}
          </SortableContext>
          {pendingRows.map((key) => (
            <PendingExerciseRow
              key={key}
              exercises={exercises}
              placeholder={t('block_exercises.search_placeholder')}
              cancelLabel={t('block_exercises.cancel')}
              onCommit={(opt) => commitPending(key, opt)}
              onCancel={() => setPendingRows((p) => p.filter((k) => k !== key))}
            />
          ))}
        </tbody>
      </table>
      {canWrite && !atLimit && (
        <button
          onClick={() => setPendingRows((p) => [...p, Date.now()])}
          style={{ ...treeAddBtnStyle, marginTop: 6 }}
        >
          {t('workout_templates.tree_add_exercise')}
        </button>
      )}
    </div>
  );
}

/* ---- Pending (new) exercise row ---- */
function PendingExerciseRow({ exercises, placeholder, cancelLabel, onCommit, onCancel }: {
  exercises: ExerciseOption[];
  placeholder: string;
  /** #1031: the `✕` is one glyph, so its accessible name is the caller's. */
  cancelLabel: string;
  onCommit: (opt: ExerciseOption) => void;
  onCancel: () => void;
}) {
  return (
    <tr>
      <td style={treeTdStyle} colSpan={2}>
        <ExerciseCombobox value={null} options={exercises} placeholder={placeholder} onChange={onCommit} />
      </td>
      <td style={treeTdStyle} colSpan={4}>
        <button onClick={onCancel} style={treeDraftRemoveBtnStyle} aria-label={cancelLabel}>✕</button>
      </td>
    </tr>
  );
}

/* ---- Existing exercise row (always-editable) ---- */
function ExerciseRow({ workoutKey, store, block, exercise, canWrite, exercises, onDelete, onDuplicate, onChanged }: {
  workoutKey: string | number;
  store: WorkoutBlockStore;
  block: HierBlock;
  exercise: HierExercise;
  canWrite: boolean;
  exercises: ExerciseOption[];
  onDelete: () => void;
  onDuplicate: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const exDragId = useExDragId();
  const t = useTranslations();
  const allowDuplicate = React.useContext(DuplicatesContext);
  const { toast } = useToast();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: exDragId(workoutKey, block.id, exercise.id),
  });

  const slug = exercise.result_type_slug;
  const [exerciseId, setExerciseId] = useState(exercise.exercise_id);
  const [infoOpen, setInfoOpen] = useState<boolean | 'male' | 'female'>(false);
  const [sets, setSets] = useState(exercise.sets != null ? String(exercise.sets) : '');
  const [minReps, setMinReps] = useState(exercise.min_reps != null ? String(exercise.min_reps) : '');
  const [maxReps, setMaxReps] = useState(exercise.max_reps != null ? String(exercise.max_reps) : '');
  const [restMin, setRestMin] = useState(exercise.rest_seconds != null ? String(exercise.rest_seconds / 60) : '');
  const [targetValue, setTargetValue] = useState(exercise.target_value != null ? String(exercise.target_value) : '');
  const [unit, setUnit] = useState(exercise.unit ?? '');

  useEffect(() => { setExerciseId(exercise.exercise_id); }, [exercise.exercise_id]);
  useEffect(() => { setSets(exercise.sets != null ? String(exercise.sets) : ''); }, [exercise.sets]);
  useEffect(() => { setMinReps(exercise.min_reps != null ? String(exercise.min_reps) : ''); }, [exercise.min_reps]);
  useEffect(() => { setMaxReps(exercise.max_reps != null ? String(exercise.max_reps) : ''); }, [exercise.max_reps]);
  useEffect(() => { setRestMin(exercise.rest_seconds != null ? String(exercise.rest_seconds / 60) : ''); }, [exercise.rest_seconds]);
  useEffect(() => { setTargetValue(exercise.target_value != null ? String(exercise.target_value) : ''); }, [exercise.target_value]);
  useEffect(() => { setUnit(exercise.unit ?? ''); }, [exercise.unit]);

  const buildBody = useCallback((overrides: Record<string, unknown> = {}) => ({
    exercise_id: exerciseId,
    sets: sets ? parseInt(sets, 10) : null,
    min_reps: minReps ? parseInt(minReps, 10) : null,
    max_reps: maxReps ? parseInt(maxReps, 10) : null,
    rest_seconds: restMin ? Math.round(parseFloat(restMin) * 60) : null,
    result_type_id: exercise.result_type_id ?? null,
    target_value: targetValue ? parseFloat(targetValue) : null,
    unit: unit || null,
    tempo: exercise.tempo,
    ...overrides,
  }), [exerciseId, sets, minReps, maxReps, restMin, exercise.result_type_id, targetValue, unit, exercise.tempo]);

  async function persist(body: ExerciseValues, opt?: ExerciseOption) {
    try {
      await store.updateExercise(block.id, exercise.id, body, opt);
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('block_exercises.error_generic'));
    }
  }

  function handleSelectExercise(opt: ExerciseOption) {
    setExerciseId(opt.id);
    const newSets = opt.sets_default != null ? String(opt.sets_default) : '';
    const newMin = opt.min_reps_default != null ? String(opt.min_reps_default) : '';
    const newMax = opt.max_reps_default != null ? String(opt.max_reps_default) : '';
    const newRest = opt.rest_default_seconds != null ? String(opt.rest_default_seconds / 60) : '';
    setSets(newSets); setMinReps(newMin); setMaxReps(newMax); setRestMin(newRest);
    persist({
      exercise_id: opt.id,
      sets: newSets ? parseInt(newSets, 10) : null,
      min_reps: newMin ? parseInt(newMin, 10) : null,
      max_reps: newMax ? parseInt(newMax, 10) : null,
      rest_seconds: newRest ? Math.round(parseFloat(newRest) * 60) : null,
      result_type_id: exercise.result_type_id ?? null,
      target_value: targetValue ? parseFloat(targetValue) : null,
      unit: unit || null,
      tempo: exercise.tempo,
    }, opt);
  }

  const rowStyle: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const numInput = (value: string, onChange: (v: string) => void, onBlur: () => void, width = 56): React.ReactNode => (
    <input
      type="number"
      min="0"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={canWrite ? onBlur : undefined}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      style={{ ...treeCellInputStyle, width }}
      // #4261 — read-only, not disabled: a disabled control takes the Theme's
      // Input Disabled Background (`!important`, `FORM_CONTROL_THEME_CSS`), which
      // painted the read-only Sets / Target / Rest cells light on a dark Theme.
      readOnly={!canWrite}
    />
  );

  return (
    <tr ref={setNodeRef} style={rowStyle}>
      {canWrite && (
        <td style={{ ...treeTdStyle, width: 20, paddingRight: 2 }}>
          <span
            {...attributes}
            {...listeners}
            aria-label={t('workout_templates.tree_drag_handle')}
            style={treeRowDragHandleStyle}
          >
            ⠿
          </span>
        </td>
      )}

      <td style={treeTdStyle}>
        {/* #1647 — the exercise image leads the name as a circle; the slot is
            reserved so rows without an image keep the same alignment. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* #2203 — clicking the image (or the read-only name) opens the exercise details;
              #3407 — one thumbnail per sex, each opening that sex's original. */}
          <span
            data-testid="exercise-info-open-image"
            style={{ minWidth: 28, height: 28, flex: '0 0 auto', display: 'inline-flex', alignItems: 'center' }}
          >
            <ExerciseMediaThumbnails exercise={exercise} part="image" onOpenImage={(g) => setInfoOpen(g ?? true)} />
          </span>
        {canWrite ? (
          <ExerciseCombobox
            value={exerciseId}
            options={exercises}
            placeholder={t('block_exercises.search_placeholder')}
            onChange={handleSelectExercise}
            selectedLabel={exerciseId === exercise.exercise_id ? exercise.exercise_name : null}
            unresolvedLabel={t('block_exercises.exercise_unavailable')}
          />
        ) : (
          <button
            type="button"
            data-testid="exercise-info-open-name"
            onClick={() => setInfoOpen(true)}
            style={{ fontSize: 13.5, padding: 0, border: 0, background: 'none', cursor: 'pointer', textAlign: 'left', color: 'inherit' }}
          >
            {exercise.exercise_name}
          </button>
        )}
        </div>
        {infoOpen && (
          <ExerciseInfoModal
            exerciseId={exercise.exercise_id}
            fallbackName={exercise.exercise_name}
            fallbackImageUrl={infoOpen === 'male' ? exercise.exercise_image_male_url ?? null
              : infoOpen === 'female' ? exercise.exercise_image_female_url ?? null
                : exercise.exercise_image_url || null}
            gender={infoOpen === 'male' || infoOpen === 'female' ? infoOpen : null}
            onClose={() => setInfoOpen(false)}
          />
        )}
      </td>

      <td style={treeTdStyle}>{numInput(sets, setSets, () => persist(buildBody({ sets: sets ? parseInt(sets, 10) : null })))}</td>

      {slug === 'repetitions' || slug === 'weight' || slug == null ? (
        <td style={treeTdStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            {numInput(minReps, setMinReps, () => persist(buildBody({ min_reps: minReps ? parseInt(minReps, 10) : null })), 44)}
            <span style={treeSeparatorTextStyle}>–</span>
            {numInput(maxReps, setMaxReps, () => persist(buildBody({ max_reps: maxReps ? parseInt(maxReps, 10) : null })), 44)}
          </div>
        </td>
      ) : (
        <td style={treeTdStyle}>{numInput(targetValue, setTargetValue, () => persist(buildBody({ target_value: targetValue ? parseFloat(targetValue) : null })), 72)}</td>
      )}

      <td style={treeTdStyle}>
        {canWrite ? (
          <input
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            onBlur={() => persist(buildBody({ unit: unit || null }))}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            style={{ ...treeCellInputStyle, width: 48 }}
            placeholder="—"
          />
        ) : <span style={{ fontSize: 13 }}>{exercise.unit ?? '—'}</span>}
      </td>

      <td style={treeTdStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
          {numInput(restMin, setRestMin, () => persist(buildBody({ rest_seconds: restMin ? Math.round(parseFloat(restMin) * 60) : null })), 48)}
          <span style={treeControlUnitStyle}>min</span>
        </div>
      </td>

      {/* Media (#720) — the video tile stays at the right; the image leads the name (#1647). */}
      <td style={{ ...treeTdStyle, textAlign: 'right' }}>
        <ExerciseMediaThumbnails exercise={exercise} part="video" />
      </td>

      {canWrite && (
        <td style={{ ...treeTdStyle, width: 32 }}>
          <ContextMenu
            ariaLabel={t('workout_templates.col_actions')}
            items={[
              ...(allowDuplicate ? [{ label: t('block_exercises.duplicate'), onClick: onDuplicate }] : []),
              { kind: 'delete' as const, label: t('block_exercises.delete'), onClick: onDelete, danger: true },
            ]}
          />
        </td>
      )}
    </tr>
  );
}

/* ---- Main builder ---- */
export function WorkoutBlockBuilder({
  workoutKey, blocksUrl = '', store: ownStore, blocks, canWrite, onChanged, dragScheme = 'builder',
  exercisesUrl = '/exercises?status=active', allowDuplicate = true,
}: {
  /** 'page' = drag-and-drop is handled by an enclosing DndContext (no context of its own). */
  dragScheme?: WorkoutDragScheme;
  /** #3485: the exercise picker's catalogue — Cordel's Base templates pick Base Exercises. */
  exercisesUrl?: string;
  /** #3485: false hides `⋮ → Duplicate` on blocks and exercises (Base templates have no such routes). */
  allowDuplicate?: boolean;
  workoutKey: number | string;
  /** The block routes the default store writes to; unused with a `store` of the caller's. */
  blocksUrl?: string;
  /** #4731: where changes go instead of `blocksUrl`'s routes. */
  store?: WorkoutBlockStore;
  blocks: HierBlock[];
  canWrite: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const store = ownStore ?? restBlockStore(apiFetch, blocksUrl);

  const [localBlocks, setLocalBlocks] = useState<HierBlock[]>(blocks);
  const [exercises, setExercises] = useState<ExerciseOption[]>([]);
  const [deletingBlock, setDeletingBlock] = useState<HierBlock | null>(null);
  const [deletingExercise, setDeletingExercise] = useState<{ block: HierBlock; item: HierExercise } | null>(null);

  useEffect(() => { setLocalBlocks(blocks); }, [blocks]);
  useEffect(() => {
    if (!canWrite) return; // read-only: no exercise picker, nothing to fetch
    apiFetch<ExerciseOption[]>(exercisesUrl).then(setExercises).catch(() => {});
  }, [canWrite, exercisesUrl]);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  async function onDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;

    const activeStr = String(active.id);
    const overStr = String(over.id);

    if (activeStr.includes(':block:')) {
      // Block reorder
      const oldI = localBlocks.findIndex((b) => mkBlockId(workoutKey, b.id) === activeStr);
      const newI = localBlocks.findIndex((b) => mkBlockId(workoutKey, b.id) === overStr);
      if (oldI < 0 || newI < 0) return;
      const reordered = arrayMove(localBlocks, oldI, newI);
      setLocalBlocks(reordered);
      try {
        await store.reorderBlocks(reordered.map((b) => b.id));
        await onChanged();
      } catch (err: any) {
        toast(err.message ?? t('workout_template_blocks.error_generic'));
        await onChanged();
      }
    } else if (activeStr.includes(':ex:')) {
      // Exercise drag — ID format: wbb:KEY:ex:BLOCKID:EXID
      const aParts = activeStr.split(':');
      const oParts = overStr.split(':');
      // oParts may be a block ID (wbb:KEY:block:BLOCKID) if dropped on block header — ignore
      if (!overStr.includes(':ex:')) return;
      const srcBlockId = parseInt(aParts[aParts.length - 2], 10);
      const tgtBlockId = parseInt(oParts[oParts.length - 2], 10);
      const srcExId = parseInt(aParts[aParts.length - 1], 10);

      if (srcBlockId === tgtBlockId) {
        // Same-block reorder
        const blockIdx = localBlocks.findIndex((b) => b.id === srcBlockId);
        if (blockIdx < 0) return;
        const exs = localBlocks[blockIdx].exercises ?? [];
        const oldI = exs.findIndex((ex) => mkExId(workoutKey, srcBlockId, ex.id) === activeStr);
        const newI = exs.findIndex((ex) => mkExId(workoutKey, srcBlockId, ex.id) === overStr);
        if (oldI < 0 || newI < 0) return;
        const reordered = arrayMove(exs, oldI, newI);
        setLocalBlocks((prev) =>
          prev.map((b, i) => i === blockIdx ? { ...b, exercises: reordered } : b),
        );
        try {
          await store.reorderExercises(srcBlockId, reordered.map((ex) => ex.id));
          await onChanged();
        } catch (err: any) {
          toast(err.message ?? t('block_exercises.error_generic'));
          await onChanged();
        }
      } else {
        // Cross-block exercise move
        try {
          await store.moveExercise(srcBlockId, srcExId, tgtBlockId);
          await onChanged();
        } catch (err: any) {
          toast(err.message ?? t('block_exercises.error_generic'));
        }
      }
    }
  }

  async function addBlock() {
    try {
      await store.addBlock();
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('workout_template_blocks.error_generic'));
    }
  }

  async function duplicateBlock(block: HierBlock) {
    try {
      await store.duplicateBlock(block.id);
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('workout_template_blocks.error_generic'));
    }
  }

  async function deleteBlock() {
    if (!deletingBlock) return;
    try {
      await store.deleteBlock(deletingBlock.id);
      setDeletingBlock(null);
      await onChanged();
    } catch (err: any) {
      setDeletingBlock(null);
      toast(err.message ?? t('workout_template_blocks.error_generic'));
    }
  }

  async function deleteExercise() {
    if (!deletingExercise) return;
    try {
      await store.deleteExercise(deletingExercise.block.id, deletingExercise.item.id);
      setDeletingExercise(null);
      await onChanged();
    } catch (err: any) {
      setDeletingExercise(null);
      toast(err.message ?? t('block_exercises.error_generic'));
    }
  }

  const body = (
    <>
      {canWrite && (
        <button onClick={addBlock} style={treeAddBtnStyle}>
          {t('workout_templates.tree_add_block')}
        </button>
      )}

      {localBlocks.length === 0 ? (
        <p style={treeEmptyTextStyle}>{t('workout_templates.tree_no_blocks')}</p>
      ) : (
        <SortableContext
          items={localBlocks.map((b) => (dragScheme === 'page' ? `block:${workoutKey}:${b.id}` : mkBlockId(workoutKey, b.id)))}
          strategy={verticalListSortingStrategy}
        >
          {localBlocks.map((b) => (
            <BlockRow
              key={b.id}
              workoutKey={workoutKey}
              store={store}
              block={b}
              canWrite={canWrite}
              exercises={exercises}
              onDuplicate={() => duplicateBlock(b)}
              onDelete={() => setDeletingBlock(b)}
              onDeleteExercise={(ex) => setDeletingExercise({ block: b, item: ex })}
              onChanged={onChanged}
            />
          ))}
        </SortableContext>
      )}

      <ConfirmDialog
        open={deletingBlock !== null}
        message={t('workout_template_blocks.confirm_delete')}
        confirmLabel={t('workout_template_blocks.delete')}
        cancelLabel={t('workout_template_blocks.cancel')}
        onConfirm={deleteBlock}
        onCancel={() => setDeletingBlock(null)}
      />
      <ConfirmDialog
        open={deletingExercise !== null}
        message={t('block_exercises.confirm_delete')}
        confirmLabel={t('block_exercises.delete')}
        cancelLabel={t('block_exercises.cancel')}
        onConfirm={deleteExercise}
        onCancel={() => setDeletingExercise(null)}
      />
    </>
  );

  return (
    <DuplicatesContext.Provider value={allowDuplicate}>
      <DragSchemeContext.Provider value={dragScheme}>
        {dragScheme === 'page' ? body : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>{body}</DndContext>
        )}
      </DragSchemeContext.Provider>
    </DuplicatesContext.Provider>
  );
}
