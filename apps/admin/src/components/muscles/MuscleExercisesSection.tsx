'use client';

import React, { useState } from 'react';
import { useApiClient } from '@/lib/apiClient';
import { cardSectionLabelStyle, formErrorStyle, mutedTextColor } from '@/components/formChrome';
import { listNameBadgeAccentStyle, listNameBadgeStyle, LIST_DIVIDER_COLOR } from '@/components/listChrome';

/**
 * #4040: a Base Muscle's **Exercises** — every exercise (Base or a gym's own)
 * that uses the muscle as primary or secondary, one row each, read from
 * `GET /platform/muscles/:id/exercises`. Collapsed by default and independent
 * per muscle; opening it is the read, so a collapsed section fetches nothing.
 * Read-only: no exercise link is changed here.
 */
export interface MuscleExerciseRow {
  id: number;
  name: string;
  display_name: string;
  gym_id: number | null;
  gym_name: string | null;
  status: string | null;
  deleted_at: string | null;
  is_primary: boolean;
  is_secondary: boolean;
}

export interface MuscleExercisesLabels {
  title: string;
  loading: string;
  empty: string;
  loadFailed: string;
  primary: string;
  secondary: string;
  system: string;
  deleted: string;
}

export function MuscleExercisesSection({
  muscleId, count, labels,
}: {
  muscleId: number;
  count: number;
  labels: MuscleExercisesLabels;
}) {
  const { apiFetch } = useApiClient();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<MuscleExerciseRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (!next || rows !== null) return;
    setError(null);
    try {
      const data = await apiFetch<MuscleExerciseRow[]>(`/platform/muscles/${muscleId}/exercises`);
      setRows(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(err?.message ?? labels.loadFailed);
    }
  }

  return (
    <div style={{ marginTop: 16, borderTop: `1px solid ${LIST_DIVIDER_COLOR}`, paddingTop: 12 }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        style={{
          ...cardSectionLabelStyle, background: 'none', border: 'none', padding: 0, margin: 0,
          cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, color: 'inherit',
        }}
      >
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        {labels.title} ({count})
      </button>
      {open && (
        <div style={{ marginTop: 8 }}>
          {error ? (
            <p style={{ ...formErrorStyle, margin: 0 }}>{error}</p>
          ) : rows === null ? (
            <p style={{ fontSize: 13, color: mutedTextColor, margin: 0 }}>{labels.loading}</p>
          ) : rows.length === 0 ? (
            <p style={{ fontSize: 13, color: mutedTextColor, margin: 0 }}>{labels.empty}</p>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {rows.map((ex) => (
                <li
                  key={ex.id}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                    padding: '6px 0', borderBottom: `1px solid ${LIST_DIVIDER_COLOR}`, fontSize: 14,
                  }}
                >
                  <span style={{ fontWeight: 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }} title={ex.display_name}>
                    {ex.display_name}
                  </span>
                  {ex.is_primary && <span style={listNameBadgeAccentStyle}>{labels.primary}</span>}
                  {ex.is_secondary && <span style={listNameBadgeStyle}>{labels.secondary}</span>}
                  {ex.deleted_at && <span style={listNameBadgeStyle}>{labels.deleted}</span>}
                  <span style={{ marginLeft: 'auto', fontSize: 13, color: mutedTextColor }}>
                    {ex.gym_id == null ? labels.system : (ex.gym_name ?? `#${ex.gym_id}`)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
