import { useCallback, useEffect, useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';

const PANEL_MIN_WIDTH = 220;
const PANEL_MAX_HEIGHT = 280; // search field + the list's 220px
const GAP = 2;
const EDGE = 8;

/**
 * Where a dropdown panel rendered in a portal goes (#1525, shared since #4759):
 * fixed under its trigger, so no scrolling ancestor (a table, a modal's body)
 * can clip it. It follows the trigger on scroll/resize, opens upwards when there
 * is no room below, stays inside the viewport and closes on a press outside.
 * `null` until the first measure. `onDismiss` must be stable.
 */
export function useAnchoredPanel(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  onDismiss: () => void,
): CSSProperties | null {
  const [pos, setPos] = useState<CSSProperties | null>(null);

  const place = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.max(PANEL_MIN_WIDTH, r.width);
    const left = Math.max(EDGE, Math.min(r.left, vw - width - EDGE));
    const below = vh - r.bottom - GAP - EDGE;
    const above = r.top - GAP - EDGE;
    const openUp = below < PANEL_MAX_HEIGHT && above > below;
    const room = Math.max(120, openUp ? above : below);
    setPos({
      position: 'fixed', left, width,
      ...(openUp ? { bottom: vh - r.top + GAP, top: 'auto' } : { top: r.bottom + GAP, bottom: 'auto' }),
      maxHeight: room, display: 'flex', flexDirection: 'column', marginTop: 0,
    });
  }, [anchorRef]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      const n = e.target as Node;
      if (anchorRef.current?.contains(n) || panelRef.current?.contains(n)) return;
      onDismiss();
    }
    document.addEventListener('mousedown', handleClick);
    // capture: scrolling any ancestor (not just the window) moves the trigger.
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, place, anchorRef, panelRef, onDismiss]);

  return pos;
}
