'use client';

import { useCallback, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { formControlStyle, themedCheckboxStyle } from './formChrome';
import {
  treeComboCaretStyle, treeComboDropdownStyle, treeComboItemEmptyStyle, treeComboItemStyle,
  treeComboListStyle, treeComboPlaceholderStyle, treeComboSearchStyle,
} from './workoutChrome';
import { useAnchoredPanel } from '@/lib/useAnchoredPanel';
import {
  filterStaffOptions, selectedStaffNames, staffSelectionText, toggleStaffId, type StaffOption,
} from '@/lib/staffMultiSelect';

/**
 * #4759: choosing specific staff members, as one control of a form's height that
 * opens a search box over a checkbox list. A search only narrows what is listed,
 * never what is ticked. The arrow keys move between the search and the options,
 * Space ticks, Escape closes and Tab past either end moves on through the form.
 */
export function StaffMultiSelect({ labelledBy, options, selected, onChange, disabled }: {
  /** The id of the element that labels the control. */
  labelledBy: string;
  options: StaffOption[];
  selected: number[];
  onChange: (next: number[]) => void;
  disabled?: boolean;
}) {
  const t = useTranslations('staff_select');
  const baseId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => { setOpen(false); setQuery(''); }, []);
  const pos = useAnchoredPanel(open, triggerRef, panelRef, close);
  const shown = filterStaffOptions(options, query);

  function onPanelKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      triggerRef.current?.focus();
      return;
    }
    const stops = Array.from(panelRef.current?.querySelectorAll<HTMLInputElement>('input') ?? []);
    const at = stops.indexOf(e.target as HTMLInputElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      stops[at + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else if (e.key === 'Tab' && at === (e.shiftKey ? 0 : stops.length - 1)) {
      // The panel lives at the end of the page: leave from the trigger, so the
      // browser's own Tab lands on the form's next (or previous) control.
      triggerRef.current?.focus();
      close();
    }
  }

  return (
    <div style={{ marginBottom: 10 }}>
      <button
        ref={triggerRef}
        id={`${baseId}-trigger`}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${baseId}-panel` : undefined}
        aria-labelledby={`${labelledBy} ${baseId}-trigger`}
        title={selected.length > 0 ? selectedStaffNames(options, selected) : undefined}
        onClick={() => (open ? close() : setOpen(true))}
        style={triggerStyle}
      >
        <span style={selected.length > 0 ? valueStyle : { ...valueStyle, ...treeComboPlaceholderStyle }}>
          {staffSelectionText(options, selected, t)}
        </span>
        <span aria-hidden="true" style={treeComboCaretStyle}>▾</span>
      </button>
      {open && pos && createPortal(
        <div ref={panelRef} id={`${baseId}-panel`} role="dialog" aria-labelledby={labelledBy} onKeyDown={onPanelKey}
          style={{ ...treeComboDropdownStyle, ...pos }}>
          <input type="search" autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={t('search')} aria-label={t('search')} style={searchStyle} />
          <div role="group" aria-labelledby={labelledBy} style={listStyle}>
            {shown.map((s) => (
              <label key={s.id} style={optionStyle}>
                <input type="checkbox" style={themedCheckboxStyle} checked={selected.includes(s.id)}
                  onChange={() => onChange(toggleStaffId(selected, s.id))} />
                {s.name}
              </label>
            ))}
          </div>
          <div role="status">{shown.length === 0 && <div style={treeComboItemEmptyStyle}>{t('no_match')}</div>}</div>
        </div>,
        document.body,
      )}
    </div>
  );
}

const triggerStyle: CSSProperties = {
  ...formControlStyle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', textAlign: 'left',
};
const valueStyle: CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const searchStyle: CSSProperties = { ...treeComboSearchStyle, flexShrink: 0 };
const listStyle: CSSProperties = { ...treeComboListStyle, flex: '0 1 auto', minHeight: 0 };
const optionStyle: CSSProperties = { ...treeComboItemStyle, display: 'flex', alignItems: 'center', gap: 8, overflowWrap: 'anywhere' };
