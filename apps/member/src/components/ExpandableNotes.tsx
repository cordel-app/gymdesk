'use client';

import { useLayoutEffect, useRef, useState } from 'react';

/**
 * #3491 / #3564 — notes clamped to two lines at the width they are given.
 *
 * Notes that fit in two lines are shown whole and are not interactive. Longer
 * ones end in an ellipsis and the text itself is a button that expands them;
 * pressing it again collapses them. No notes renders nothing at all. The clamp
 * is measured (re-measured on a width change), never a character count, and
 * line breaks are kept (`pre-wrap`). It resolves no locale key: the caller
 * hands it the two accessible labels and the text's own style.
 */
export function ExpandableNotes({ notes, expandLabel, collapseLabel, style }: {
  notes: string | null | undefined;
  expandLabel: string;
  collapseLabel: string;
  style?: React.CSSProperties;
}) {
  const text = notes?.trim() ? notes : null;
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  // A new text starts collapsed and is measured again.
  useLayoutEffect(() => { setExpanded(false); }, [text]);

  // Measured while clamped: the notes overflow two lines when the clamped box
  // is shorter than its content. Re-measured when the width changes.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);

  if (!text) return null;
  const textStyle = { ...styles.notes, ...style };
  return overflows || expanded ? (
    <button type="button" onClick={() => setExpanded((e) => !e)} aria-expanded={expanded}
            title={expanded ? collapseLabel : expandLabel} style={styles.toggle}>
      <span ref={ref} style={{ ...textStyle, ...(expanded ? {} : styles.clamped) }}>{text}</span>
    </button>
  ) : (
    <span ref={ref} style={{ ...textStyle, ...styles.clamped }}>{text}</span>
  );
}

const styles: Record<string, React.CSSProperties> = {
  notes: {
    display: 'block', margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', textAlign: 'left',
  },
  clamped: {
    display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden',
  },
  toggle: {
    display: 'block', width: '100%', padding: 0, margin: 0, background: 'none', border: 'none',
    font: 'inherit', color: 'inherit', textAlign: 'left', cursor: 'pointer',
  },
};
