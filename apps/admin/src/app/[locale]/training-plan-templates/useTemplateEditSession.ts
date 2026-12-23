'use client';

import { useRef, useState } from 'react';
import type { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import type { HierBlock } from '../workout-templates/summaries';
import { draftWorkoutsPayload, newDraftWorkout, type DraftWorkout } from './templateWorkoutDraft';
import {
  EMPTY_TEMPLATE_FORM, templateFormFromRow, templatePayload, type TemplateForm,
} from './trainingPlanTemplateList';
import type { Hierarchy, TrainingPlanTreeEndpoints } from './TrainingPlanTree';

/**
 * #4730: one edit session of a Training Plan Template, from `⋮ → Edit` to Save
 * or Cancel, for the gym's page and Cordel's Base page. It holds the fields and
 * the workout list as one draft: Save sends both in one PUT, which the API
 * applies in one transaction, and Cancel drops both without calling the API.
 */
export function useTemplateEditSession({ endpoints, t, onTreeLoaded, onSaved }: {
  endpoints: TrainingPlanTreeEndpoints;
  t: ReturnType<typeof useTranslations>;
  /** The stored tree, read again when the session starts. */
  onTreeLoaded: (id: number, hierarchy: Hierarchy) => void;
  onSaved: (id: number) => void;
}) {
  const { apiFetch } = useApiClient();
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setFormState] = useState<TemplateForm>(EMPTY_TEMPLATE_FORM);
  /** `null` until the stored list is read; Save waits for it. */
  const [workouts, setWorkouts] = useState<DraftWorkout[] | null>(null);
  const [workoutsError, setWorkoutsError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // What the closures below read after an await: a session that ended, or a save in flight.
  const session = useRef(0);
  const savingRef = useRef(false);

  async function readWorkouts(id: number) {
    const current = session.current;
    setWorkoutsError(false);
    try {
      const h = await apiFetch<Hierarchy>(`${endpoints.templatesRoot}/${id}/hierarchy`);
      if (session.current !== current) return;
      setWorkouts(h.workouts ?? []);
      onTreeLoaded(id, h);
    } catch {
      if (session.current === current) setWorkoutsError(true);
    }
  }

  function start(row: Parameters<typeof templateFormFromRow>[0] & { id: number }) {
    if (savingRef.current || editingId === row.id) return;
    session.current += 1;
    setEditingId(row.id);
    setFormState(templateFormFromRow(row));
    setWorkouts(null);
    setError(null);
    readWorkouts(row.id);
  }

  /** Ends the session and drops the draft; nothing was sent, so nothing has to be undone. */
  function close() {
    session.current += 1;
    setEditingId(null);
    setWorkouts(null);
    setWorkoutsError(false);
    setError(null);
  }

  // A change made while the save is in flight would be neither sent nor shown as lost.
  function setForm(next: TemplateForm) { if (!savingRef.current) setFormState(next); }
  function changeWorkouts(change: (draft: DraftWorkout[]) => DraftWorkout[]) {
    if (!savingRef.current) setWorkouts((draft) => draft && change(draft));
  }

  /** Lists the workout at once, then reads its blocks to show them. */
  async function addWorkout(workout: { id: number; name: string }, dayValue: string) {
    if (savingRef.current) return;
    const added = newDraftWorkout(workout, dayValue);
    const settle = (patch: Partial<DraftWorkout>) => setWorkouts((draft) => draft
      && draft.map((w) => (w.id === added.id ? { ...w, ...patch } : w)));
    setWorkouts((draft) => draft && [...draft, added]);
    try {
      const detail = await apiFetch<{ blocks: HierBlock[] | null }>(`${endpoints.workoutTemplatesRoot}/${workout.id}`);
      settle({ blocks: detail.blocks, blocksState: undefined });
    } catch {
      settle({ blocksState: 'error' });
    }
  }

  async function save() {
    if (editingId === null || workouts === null || savingRef.current) return;
    const payload = templatePayload(form);
    if (!payload.ok) { setError(t(payload.errorKey)); return; }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`${endpoints.templatesRoot}/${editingId}`, {
        method: 'PUT',
        body: JSON.stringify({ ...payload.body, workouts: draftWorkoutsPayload(workouts) }),
      });
    } catch (err: any) {
      const code = err?.body?.code;
      setError(code === 'workouts_changed' ? t('error_workouts_changed')
        : code === 'workout_not_assignable' ? t('error_workout_not_assignable')
        : (err.message ?? t('error_generic')));
      return;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
    close();
    onSaved(editingId);
  }

  return {
    editingId, form, workouts, workoutsError, error, saving,
    start, close, save, setForm, changeWorkouts, addWorkout,
    retryWorkouts: () => { if (editingId !== null) readWorkouts(editingId); },
  };
}

export type TemplateEditSession = ReturnType<typeof useTemplateEditSession>;
