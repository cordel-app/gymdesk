'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAnchoredPanel } from '@/lib/useAnchoredPanel';
import { inputFocusBorderColor } from '@/components/formChrome';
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
/** An option with something on its right: the name takes what is left, the rest keeps its size. */
const trailingRowStyle: React.CSSProperties = { ...leadingRowStyle, display: 'flex', flex: '1 1 auto' };
/** The option the keyboard is on: a bar in the Theme's focus colour, apart from the selected tint. */
const ACTIVE_ITEM_SHADOW = `inset 3px 0 0 ${inputFocusBorderColor}`;
const leadingNameStyle: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/**
 * The searchable exercise picker shared by Assigned Training Plans and Workout
 * Templates (#1525). The panel is rendered in a portal with fixed positioning,
 * so no workout, block or table container (`overflow: auto`) can clip it; it
 * follows its trigger on scroll/resize, opens upwards when there is no room
 * below and is kept inside the viewport horizontally.
 *
 * #4820: it is an ARIA combobox. The arrows, Home and End move through the
 * options, Enter picks, Escape and Tab close, and focus returns to the trigger.
 */
export function ExerciseCombobox<T extends ExerciseComboOption>({
  value, options, placeholder, onChange, renderLeading, selectedLabel, unresolvedLabel,
  renderTrailing, onClear, triggerStyle, labelledBy, autoFocus,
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
  /** #4820: what an option carries at its right edge (a goal's target type). Presentational only too. */
  renderTrailing?: (opt: T) => React.ReactNode;
  /** #4820: offers the placeholder as a first option that clears the selection, as a `<select>` does. */
  onClear?: () => void;
  /** #4820: the trigger's own box, for a form whose controls are full size. */
  triggerStyle?: React.CSSProperties;
  /** #4820: the id of the field's visible label. */
  labelledBy?: string;
  autoFocus?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const baseId = useId();
  const [active, setActive] = useState(-1);

  const selected = options.find((o) => o.id === value);
  const fallbackLabel = value != null && !selected
    ? (selectedLabel?.trim() || unresolvedLabel || null)
    : null;
  // #967 §7: the same three things the API's `?q=` matches — the displayed
  // name, the base name and every stored translation.
  const filtered = query ? options.filter((o) => exerciseMatchesQuery(o, query)) : options;
  // `null` is the row that clears the selection; a search hides it.
  const rows: (T | null)[] = onClear && !query ? [null, ...filtered] : filtered;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  const dismiss = useCallback(() => { setOpen(false); setQuery(''); }, []);
  const pos = useAnchoredPanel(open, containerRef, panelRef, dismiss);

  function handleOpen() {
    setOpen(true);
    setQuery('');
    setActive(value == null ? -1 : rowsWhenOpened().findIndex((o) => o?.id === value));
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function rowsWhenOpened(): (T | null)[] {
    return onClear ? [null, ...options] : options;
  }

  function close() {
    dismiss();
    triggerRef.current?.focus();
  }

  // Keeps the keyboard's option in view, and the selected one when the list opens.
  const placed = pos !== null;
  useEffect(() => {
    if (!open || !placed || active < 0) return;
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, placed, active]);

  function pick(opt: T | null) {
    if (opt) onChange(opt); else onClear?.();
    close();
  }

  function onSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const last = rows.length - 1;
    const moveTo = (index: number) => { e.preventDefault(); setActive(index); };
    switch (e.key) {
      case 'Escape': close(); break;
      // Not prevented: focus is back on the trigger, so Tab goes on from there.
      case 'Tab': close(); break;
      case 'ArrowDown': moveTo(active >= last ? Math.min(0, last) : active + 1); break;
      case 'ArrowUp': moveTo(active <= 0 ? last : active - 1); break;
      // With text typed, Home and End stay the text cursor's.
      case 'Home': if (!query) moveTo(Math.min(0, last)); break;
      case 'End': if (!query) moveTo(last); break;
      case 'Enter':
        e.preventDefault();
        if (active >= 0 && active <= last) pick(rows[active]);
        else if (filtered.length === 1) pick(filtered[0]);
        break;
    }
  }

  function renderOption(opt: T): React.ReactNode {
    if (!renderLeading && !renderTrailing) return exerciseName(opt);
    return (
      <span style={renderTrailing ? trailingRowStyle : leadingRowStyle}>
        {renderLeading?.(opt)}
        <span
          style={renderTrailing ? { ...leadingNameStyle, flex: '1 1 auto', textAlign: 'left' } : leadingNameStyle}
          title={renderTrailing ? exerciseName(opt) : undefined}
        >
          {exerciseName(opt)}
        </span>
        {renderTrailing && <span style={{ flexShrink: 0, display: 'inline-flex' }}>{renderTrailing(opt)}</span>}
      </span>
    );
  }

  return (
    <div ref={containerRef} style={{ position: 'relative', minWidth: 160 }}>
      <button
        ref={triggerRef}
        id={`${baseId}-trigger`}
        type="button"
        onClick={handleOpen}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); handleOpen(); } }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={labelledBy ? `${labelledBy} ${baseId}-trigger` : undefined}
        autoFocus={autoFocus}
        style={{ ...treeComboTriggerStyle, ...triggerStyle }}
      >
        {selected
          ? renderOption(selected)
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
            onChange={(e) => { setQuery(e.target.value); setActive(-1); }}
            placeholder={placeholder}
            role="combobox"
            aria-expanded
            aria-autocomplete="list"
            aria-controls={`${baseId}-list`}
            aria-activedescendant={active >= 0 && active < rows.length ? optionId(active) : undefined}
            aria-label={labelledBy ? undefined : placeholder}
            aria-labelledby={labelledBy}
            style={treeComboSearchStyle}
            onKeyDown={onSearchKeyDown}
          />
          <ul
            ref={listRef}
            id={`${baseId}-list`}
            role="listbox"
            aria-label={labelledBy ? undefined : placeholder}
            aria-labelledby={labelledBy}
            style={{ ...treeComboListStyle, flex: '1 1 auto', minHeight: 0 }}
          >
            {filtered.length === 0 && <li role="presentation" style={treeComboItemEmptyStyle}>—</li>}
            {rows.map((opt, index) => {
              const isSelected = opt ? opt.id === value : value == null;
              return (
                <li
                  key={opt ? opt.id : 'clear'}
                  id={optionId(index)}
                  role="option"
                  aria-selected={isSelected}
                  data-active={index === active}
                  // Prevented, so the press does not take the focus `pick` gives back to the trigger.
                  onMouseDown={(e) => { e.preventDefault(); pick(opt); }}
                  style={{
                    ...treeComboItemStyle,
                    background: isSelected ? TREE_COMBO_ITEM_SELECTED_BG : undefined,
                    boxShadow: index === active ? ACTIVE_ITEM_SHADOW : undefined,
                  }}
                >
                  {opt ? renderOption(opt) : <span style={treeComboPlaceholderStyle}>{placeholder}</span>}
                </li>
              );
            })}
          </ul>
        </div>,
        document.body,
      )}
    </div>
  );
}
