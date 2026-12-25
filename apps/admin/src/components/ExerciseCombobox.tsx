'use client';

import React, { useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAnchoredPanel } from '@/lib/useAnchoredPanel';
import { exerciseMatchesQuery, exerciseName } from '@/lib/exerciseNames';
import {
  TREE_COMBO_ITEM_SELECTED_BG, treeComboCaretStyle, treeComboDropdownStyle, treeComboItemEmptyStyle,
  treeComboItemStyle, treeComboListStyle, treeComboPlaceholderStyle, treeComboSearchStyle,
  treeComboTriggerStyle,
} from '@/components/workoutChrome';

export interface ExerciseComboOption {
  id: number; name: string;
  /** #967: the name in the user's language, and the stored translations a search also matches. */
  display_name?: string | null; translations?: Record<string, string> | null;
}

const leadingRowStyle: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 };
const leadingNameStyle: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/**
 * The searchable exercise picker shared by Assigned Training Plans and Workout
 * Templates (#1525). The panel is rendered in a portal with fixed positioning,
 * so no workout, block or table container (`overflow: auto`) can clip it; it
 * follows its trigger on scroll/resize, opens upwards when there is no room
 * below and is kept inside the viewport horizontally.
 */
export function ExerciseCombobox<T extends ExerciseComboOption>({
  value, options, placeholder, onChange, renderLeading, selectedLabel, unresolvedLabel,
}: {
  value: number | null;
  options: T[];
  placeholder: string;
  onChange: (opt: T) => void;
  /**
   * #3837: the name of the selected item as the caller already knows it (an
   * assigned plan's `exercise_name`), shown when `value` is not among the
   * loaded `options` — a System exercise the gym's list does not carry, say.
   * Without it a selected exercise read as the empty search placeholder.
   */
  selectedLabel?: string | null;
  /** #3837: shown when `value` is set but neither an option nor `selectedLabel` names it. */
  unresolvedLabel?: string;
  /**
   * #3328 stage 4: what an option carries left of its name (a Base Meal's
   * thumbnail), in the trigger and in the list alike. Presentational only: it
   * must not be interactive, since a press on an option is what picks it.
   */
  renderLeading?: (opt: T) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = options.find((o) => o.id === value);
  const fallbackLabel = value != null && !selected
    ? (selectedLabel?.trim() || unresolvedLabel || null)
    : null;
  // #967 §7: the same three things the API's `?q=` matches — the displayed
  // name, the base name and every stored translation.
  const filtered = query ? options.filter((o) => exerciseMatchesQuery(o, query)) : options;

  const dismiss = useCallback(() => { setOpen(false); setQuery(''); }, []);
  const pos = useAnchoredPanel(open, containerRef, panelRef, dismiss);

  function handleOpen() {
    setOpen(true);
    setQuery('');
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function pick(opt: T) {
    onChange(opt);
    setOpen(false);
    setQuery('');
  }

  return (
    <div ref={containerRef} style={{ position: 'relative', minWidth: 160 }}>
      <button type="button" onClick={handleOpen} style={treeComboTriggerStyle}>
        {selected
          ? (renderLeading
            ? <span style={leadingRowStyle}>{renderLeading(selected)}<span style={leadingNameStyle}>{exerciseName(selected)}</span></span>
            : exerciseName(selected))
          : fallbackLabel
            ? <span style={leadingNameStyle}>{fallbackLabel}</span>
            : <span style={treeComboPlaceholderStyle}>{placeholder}</span>}
        <span style={treeComboCaretStyle}>▾</span>
      </button>
      {open && pos && typeof document !== 'undefined' && createPortal(
        <div ref={panelRef} style={{ ...treeComboDropdownStyle, ...pos }}>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            style={treeComboSearchStyle}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { setOpen(false); setQuery(''); }
              if (e.key === 'Enter' && filtered.length === 1) pick(filtered[0]);
            }}
          />
          <ul style={{ ...treeComboListStyle, flex: '1 1 auto', minHeight: 0 }}>
            {filtered.length === 0 && <li style={treeComboItemEmptyStyle}>—</li>}
            {filtered.map((opt) => (
              <li
                key={opt.id}
                onMouseDown={() => pick(opt)}
                style={{ ...treeComboItemStyle, background: opt.id === value ? TREE_COMBO_ITEM_SELECTED_BG : undefined }}
              >
                {renderLeading
                  ? <span style={leadingRowStyle}>{renderLeading(opt)}<span style={leadingNameStyle}>{exerciseName(opt)}</span></span>
                  : exerciseName(opt)}
              </li>
            ))}
          </ul>
        </div>,
        document.body,
      )}
    </div>
  );
}
