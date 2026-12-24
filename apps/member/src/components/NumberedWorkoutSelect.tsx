'use client';

import { inputStyle, memberTheme, sectionCardStyle } from '@/lib/memberChrome';

export interface NumberedSelectOption {
  id: number; label: string; done: boolean;
  /** #4744: saved for another date of the same week. Informational: it stays selectable. */
  assigned: boolean;
}

/**
 * #4719: the numbered workouts of a plan's week. A native `<select>` cannot draw a chip
 * inside an option, so one completed or already assigned this week (#4744) says so in its
 * text and is repeated with its chips under the control. Presentational: labels arrive
 * resolved, the API decides `locked` and `done`.
 */
export function NumberedWorkoutSelect({
  id, label, placeholder, doneLabel, assignedLabel, lockedHint, options, value, locked, busy, onSelect,
}: {
  id: string; label: string; placeholder: string; doneLabel: string; assignedLabel: string; lockedHint: string;
  options: NumberedSelectOption[]; value: number | null; locked: boolean; busy: boolean;
  onSelect: (workoutId: number | null) => void;
}) {
  const flagged = options.filter((o) => o.done || o.assigned);
  const optionText = (o: NumberedSelectOption) =>
    [o.label, o.done && `✓ ${doneLabel}`, o.assigned && assignedLabel].filter(Boolean).join(' · ');
  return (
    <div style={styles.card}>
      <label htmlFor={id} style={styles.label}>{label}</label>
      <select id={id} value={value ?? ''} disabled={locked || busy} style={styles.select}
              aria-describedby={locked ? `${id}-hint` : undefined}
              onChange={(e) => onSelect(e.target.value === '' ? null : Number(e.target.value))}>
        <option value="">{placeholder}</option>
        {options.map((o) => <option key={o.id} value={o.id}>{optionText(o)}</option>)}
      </select>
      {locked && <p id={`${id}-hint`} style={styles.hint}>{lockedHint}</p>}
      {flagged.length > 0 && (
        <ul style={styles.chips}>
          {flagged.map((o) => (
            <li key={o.id} style={styles.chipRow}>
              <span style={styles.chipName}>{o.label}</span>
              {o.done && <span style={chipStyle(memberTheme.statusSuccess)}>✓ {doneLabel}</span>}
              {o.assigned && <span style={chipStyle(memberTheme.statusInfo)}>{assignedLabel}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const chipStyle = (color: string): React.CSSProperties => ({
  flexShrink: 0, fontSize: 11, fontWeight: 600, borderRadius: 999, padding: '2px 8px', color,
  background: `color-mix(in srgb, ${color} 12%, ${memberTheme.surface})`,
});

const styles: Record<string, React.CSSProperties> = {
  card: { ...sectionCardStyle, padding: 12, marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 8 },
  label: { fontSize: 13, fontWeight: 600, color: memberTheme.textMuted },
  select: { ...inputStyle, width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 8, fontSize: 16 },
  hint: { margin: 0, fontSize: 12, color: memberTheme.textMuted },
  chips: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 },
  chipRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 13, color: memberTheme.text },
  chipName: { minWidth: 0, overflowWrap: 'anywhere' },
};
