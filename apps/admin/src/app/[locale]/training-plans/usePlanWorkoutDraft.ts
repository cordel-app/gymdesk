'use client';

import { useRef, useState } from 'react';
import { useApiClient } from '@/lib/apiClient';
import { workoutFromTemplate, type DraftChange, type Workout, type WorkoutTemplateDetail } from './planWorkoutDraft';

/**
 * #4731: the workouts of the plan being edited, from `⋮ → Edit` to Save or Cancel. They are read
 * again when the session starts, changed only here, and sent by the page's one Save. Ending the
 * session drops them; nothing was written, so nothing has to be undone.
 */
export function usePlanWorkoutDraft<P extends { workouts?: Workout[] | null }>({ onLoaded, onLoadError, onAddError }: {
  onLoaded: (id: number, plan: P) => void;
  onLoadError: (err: any) => void;
  onAddError: (err: any) => void;
}) {
  const { apiFetch } = useApiClient();
  /** `null` until the stored tree is read; Save waits for it. */
  const [workouts, setWorkouts] = useState<Workout[] | null>(null);
  const [adding, setAdding] = useState(false);
  // Read by the requests in flight, which outlive a render: a session that ended takes no answer.
  const session = useRef(0);
  const frozen = useRef(false);

  function end() {
    session.current += 1;
    frozen.current = false;
    setWorkouts(null);
    setAdding(false);
  }

  async function begin(id: number) {
    end();
    const current = session.current;
    try {
      const plan = await apiFetch<P>(`/training-plans/${id}`);
      if (session.current !== current) return;
      setWorkouts(plan.workouts ?? []);
      onLoaded(id, plan);
    } catch (err) {
      if (session.current === current) onLoadError(err);
    }
  }

  function change(next: DraftChange) {
    if (!frozen.current) setWorkouts((draft) => draft && next(draft));
  }

  /** Copies a Workout Template into the draft once its content is read. */
  async function add(workoutTemplateId: number, dayValue: string) {
    if (adding || frozen.current) return;
    const current = session.current;
    setAdding(true);
    try {
      const template = await apiFetch<WorkoutTemplateDetail>(`/workout-templates/${workoutTemplateId}`);
      if (session.current !== current) return;
      const added = workoutFromTemplate(template, dayValue);
      setWorkouts((draft) => draft && [...draft, added]);
    } catch (err) {
      if (session.current === current) onAddError(err);
    } finally {
      if (session.current === current) setAdding(false);
    }
  }

  return {
    workouts, adding, begin, end, change, add,
    /** While a save is in flight a change would be neither sent nor shown as lost, so none is taken. */
    freeze: (on: boolean) => { frozen.current = on; },
    isFrozen: () => frozen.current,
  };
}
