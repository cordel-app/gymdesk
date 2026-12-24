'use client';

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { inputStyle, memberTheme, sectionCardStyle, statusPillStyle, type StatusTone } from '@/lib/memberChrome';

export interface NumberedSelectOption {
  id: number; label: string; done: boolean;
  /** #4744: "Assigned on Monday", when it is saved for another date of the week. Informational: it stays selectable. */
  assignedLabel: string | null;
}

/**
 * #4719: the numbered workouts of a plan's week. A select-only combobox rather than a
 * native `<select>`, which cannot draw a chip inside an option (#4744): each option carries
 * its own chips on the workout's line, and nothing is repeated under the control. Focus stays
 * on the control and `aria-activedescendant` names the option the keyboard is on.
 * Presentational: labels arrive resolved, the API decides `locked` and `done`.
 */
export function NumberedWorkoutSelect({
  id, label, placeholder, doneLabel, lockedHint, options, value, locked, busy, onSelect,
}: {
  id: string; label: string; placeholder: string; doneLabel: string; lockedHint: string;
  options: NumberedSelectOption[]; value: number | null; locked: boolean; busy: boolean;
  onSelect: (workoutId: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const controlRef = useRef<HTMLButtonElement>(null);
  // The first entry is "no workout", as the empty option of a `<select>`.
  const entries: (NumberedSelectOption | null)[] = [null, ...options];
  const current = options.find((o) => o.id === value) ?? null;
  const expanded = open && !locked && !busy;
  const optionId = (index: number) => `${id}-option-${index}`;

  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [expanded]);

  useEffect(() => {
    if (expanded) document.getElementById(`${id}-option-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [expanded, active, id]);

  function show() {
    if (locked || busy) return;
    setActive(entries.indexOf(current));
    setOpen(true);
  }

  function choose(index: number) {
    setOpen(false);
    const next = entries[index]?.id ?? null;
    if (next !== value) onSelect(next);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (!expanded) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); show(); }
      return;
    }
    const last = entries.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: Math.min(active + 1, last), ArrowUp: Math.max(active - 1, 0), Home: 0, End: last,
    };
    if (e.key in moves) { e.preventDefault(); setActive(moves[e.key]); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
    else if (e.key === 'Tab') setOpen(false);
  }

  const line = (o: NumberedSelectOption | null) => (
    <>
      <span style={styles.name}>{o ? o.label : placeholder}</span>
      {o && (o.done || o.assignedLabel) && (
        <span style={styles.chips}>
          {o.done && <span style={chipStyle('success')}>✓ {doneLabel}</span>}
          {o.assignedLabel && <span style={chipStyle('info')}>{o.assignedLabel}</span>}
        </span>
      )}
    </>
  );

  return (
    <div style={styles.card}>
      <span id={`${id}-label`} style={styles.label} onClick={() => controlRef.current?.focus()}>{label}</span>
      <div ref={rootRef} style={styles.root}>
        <button ref={controlRef} id={id} type="button" role="combobox" aria-haspopup="listbox"
                aria-expanded={expanded} aria-controls={expanded ? `${id}-listbox` : undefined}
                aria-labelledby={`${id}-label ${id}`}
                aria-activedescendant={expanded ? optionId(active) : undefined}
                aria-describedby={locked ? `${id}-hint` : undefined}
                // Busy is not `disabled`, which would drop the focus on every choice.
                disabled={locked} aria-disabled={locked || busy}
                onClick={() => (expanded ? setOpen(false) : show())} onKeyDown={onKeyDown}
                style={{ ...styles.control, ...(locked || busy ? styles.off : null) }}>
          {line(current)}
          <span aria-hidden="true" style={styles.caret}>▾</span>
        </button>
        {expanded && (
          <div id={`${id}-listbox`} role="listbox" aria-labelledby={`${id}-label`} style={styles.listbox}
               // Pressing an option leaves the focus on the control.
               onMouseDown={(e) => e.preventDefault()}>
            {entries.map((o, index) => {
              const selected = (o?.id ?? null) === value;
              return (
                <div key={o?.id ?? 'none'} id={optionId(index)} role="option" aria-selected={selected}
                     onClick={() => choose(index)} onPointerMove={() => { if (index !== active) setActive(index); }}
                     style={{
                       ...styles.option,
                       ...(selected ? styles.selected : null),
                       ...(index === active ? styles.active : null),
                     }}>
                  {line(o)}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {locked && <p id={`${id}-hint`} style={styles.hint}>{lockedHint}</p>}
    </div>
  );
}

const chipStyle = (tone: StatusTone): CSSProperties => ({
  ...statusPillStyle(tone), fontSize: 11, padding: '2px 8px', whiteSpace: 'normal',
});

const styles: Record<string, CSSProperties> = {
  card: { ...sectionCardStyle, padding: 12, marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 8 },
  label: { fontSize: 13, fontWeight: 600, color: memberTheme.textMuted },
  root: { position: 'relative' },
  control: {
    ...inputStyle, width: '100%', boxSizing: 'border-box', padding: '10px 12px', fontSize: 16, fontFamily: 'inherit',
    textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8,
  },
  off: { opacity: 0.6, cursor: 'default' },
  caret: { flexShrink: 0, color: memberTheme.textMuted },
  listbox: {
    position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 50, overflow: 'hidden',
    background: memberTheme.surface, color: memberTheme.text, borderRadius: 8,
    border: `1px solid ${memberTheme.inputBorder}`, boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
  },
  option: {
    display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, boxSizing: 'border-box', padding: '8px 12px',
    fontSize: 15, cursor: 'pointer', borderLeft: '3px solid transparent',
  },
  selected: { fontWeight: 700, borderLeftColor: memberTheme.primaryButton },
  active: { background: `color-mix(in srgb, ${memberTheme.primaryButton} 10%, ${memberTheme.surface})` },
  // The name takes what the chips leave and wraps there, so both stay on one row.
  name: { flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' },
  chips: { flex: '0 1 auto', maxWidth: '60%', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 4 },
  hint: { margin: 0, fontSize: 12, color: memberTheme.textMuted },
};
