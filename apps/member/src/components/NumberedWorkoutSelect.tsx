'use client';

import { inputStyle, memberTheme, sectionCardStyle } from '@/lib/memberChrome';

export interface NumberedSelectOption { id: number; label: string; done: boolean }

/**
 * #4719: the numbered workouts of a plan's week. A native `<select>` cannot draw a chip
 * inside an option, so a completed one says so in its text and is repeated as a chip under
 * the control. Presentational: labels arrive resolved, the API decides `locked` and `done`.
 */
export function NumberedWorkoutSelect({
  id, label, placeholder, doneLabel, lockedHint, options, value, locked, busy, onSelect,
}: {
  id: string; label: string; placeholder: string; doneLabel: string; lockedHint: string;
  options: NumberedSelectOption[]; value: number | null; locked: boolean; busy: boolean;
  onSelect: (workoutId: number | null) => void;
}) {
  const done = options.filter((o) => o.done);
  return (
    <div style={styles.card}>
      <label htmlFor={id} style={styles.label}>{label}</label>
      <select id={id} value={value ?? ''} disabled={locked || busy} style={styles.select}
              aria-describedby={locked ? `${id}-hint` : undefined}
              onChange={(e) => onSelect(e.target.value === '' ? null : Number(e.target.value))}>
        <option value="">{placeholder}</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.done ? `${o.label} ✓ ${doneLabel}` : o.label}</option>)}
      </select>
      {locked && <p id={`${id}-hint`} style={styles.hint}>{lockedHint}</p>}
      {done.length > 0 && (
        <ul style={styles.chips}>
          {done.map((o) => (
            <li key={o.id} style={styles.doneRow}>
              <span style={styles.doneName}>{o.label}</span>
              <span style={styles.doneChip}>✓ {doneLabel}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  card: { ...sectionCardStyle, padding: 12, marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 8 },
  label: { fontSize: 13, fontWeight: 600, color: memberTheme.textMuted },
  select: { ...inputStyle, width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 8, fontSize: 16 },
  hint: { margin: 0, fontSize: 12, color: memberTheme.textMuted },
  chips: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 },
  doneRow: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: memberTheme.text },
  doneName: { minWidth: 0, overflowWrap: 'anywhere' },
  doneChip: { flexShrink: 0, fontSize: 11, fontWeight: 600, borderRadius: 999, padding: '2px 8px', color: memberTheme.statusSuccess, background: `color-mix(in srgb, ${memberTheme.statusSuccess} 12%, ${memberTheme.surface})` },
};
