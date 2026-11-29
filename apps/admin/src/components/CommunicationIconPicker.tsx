'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CommunicationIcon, NoCommunicationIcon, type CommunicationIconId } from './communicationIcons';
import { ICON_GRID_CELLS, ICON_GRID_COLUMNS, iconGridIndex, iconLabelKey, moveIconGridIndex } from '@/lib/communicationIconPicker';

/**
 * #3563: the optional icon of a staff communication, placed left of the Title
 * field in every compose form. The trigger shows the chosen icon (or the "no
 * icon" symbol); it opens a fixed 5 × 5 grid of all 25 choices at once, each
 * cell a radio named by its tooltip and its accessible label. Arrow keys,
 * Home/End move between cells, Enter/Space choose, Escape closes.
 *
 * The icons draw in the Theme's primary colour (`--gd-primary-btn`), never a hex
 * of their own. The component names no endpoint: the form owns the value.
 */
export function CommunicationIconPicker({ value, onChange, disabled }: {
  value: CommunicationIconId | null;
  onChange: (next: CommunicationIconId | null) => void;
  disabled?: boolean;
}) {
  const t = useTranslations('communication_icons');
  const [open, setOpen] = useState(false);
  const [focusIndex, setFocusIndex] = useState(iconGridIndex(value));
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cellRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    cellRefs.current[focusIndex]?.focus();
  }, [open, focusIndex]);

  useEffect(() => {
    if (!open) return;
    function onDocDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [open]);

  function openGrid() {
    setFocusIndex(iconGridIndex(value));
    setOpen(true);
  }

  function choose(id: CommunicationIconId | null) {
    onChange(id);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function onGridKey(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const next = moveIconGridIndex(focusIndex, e.key);
    if (next !== null) {
      e.preventDefault();
      setFocusIndex(next);
    }
  }

  const currentName = t(iconLabelKey(value));

  return (
    <div ref={wrapRef} style={{ position: 'relative', flexShrink: 0 }}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={t('picker_value', { name: currentName })}
        title={t('picker_value', { name: currentName })}
        onClick={() => (open ? setOpen(false) : openGrid())}
        style={triggerStyle}
      >
        {value ? <CommunicationIcon id={value} size={22} /> : <NoCommunicationIcon size={22} />}
      </button>
      {open && (
        <div
          role="radiogroup"
          aria-label={t('picker_label')}
          onKeyDown={onGridKey}
          style={gridStyle}
        >
          {ICON_GRID_CELLS.map((id, i) => {
            const name = t(iconLabelKey(id));
            const selected = (value ?? null) === id;
            return (
              <button
                key={id ?? 'none'}
                ref={(el) => { cellRefs.current[i] = el; }}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={name}
                title={name}
                tabIndex={i === focusIndex ? 0 : -1}
                onClick={() => choose(id)}
                onFocus={() => setFocusIndex(i)}
                style={selected ? { ...cellStyle, ...cellSelectedStyle } : cellStyle}
              >
                {id ? <CommunicationIcon id={id} size={22} /> : <NoCommunicationIcon size={22} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const ICON_COLOR = 'var(--gd-primary-btn, #6c63ff)';

const triggerStyle: React.CSSProperties = {
  width: 38,
  height: 38,
  boxSizing: 'border-box',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 6,
  border: '1px solid var(--gd-input-border, #d1d5db)',
  background: 'var(--gd-input-bg, #ffffff)',
  color: ICON_COLOR,
  cursor: 'pointer',
  padding: 0,
};

const gridStyle: React.CSSProperties = {
  position: 'absolute',
  top: 'calc(100% + 4px)',
  left: 0,
  zIndex: 50,
  display: 'grid',
  gridTemplateColumns: `repeat(${ICON_GRID_COLUMNS}, 36px)`,
  gap: 4,
  padding: 8,
  borderRadius: 8,
  border: '1px solid var(--gd-input-border, #d1d5db)',
  background: 'var(--gd-input-bg, #ffffff)',
  boxShadow: '0 6px 20px rgba(0,0,0,0.15)',
};

const cellStyle: React.CSSProperties = {
  width: 36,
  height: 36,
  boxSizing: 'border-box',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 6,
  border: '2px solid transparent',
  background: 'transparent',
  color: ICON_COLOR,
  cursor: 'pointer',
  padding: 0,
};

const cellSelectedStyle: React.CSSProperties = {
  border: `2px solid ${ICON_COLOR}`,
  background: 'color-mix(in srgb, var(--gd-primary-btn, #6c63ff) 12%, transparent)',
};
