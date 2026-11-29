'use client';

import { ExpandableNotes } from './ExpandableNotes';
import { memberTheme } from '@/lib/memberChrome';

/**
 * #3491 — My Nutrition's plan header: the Assigned Nutrition Plan's name and
 * its Member Notes, directly on the page background: no card, border, accent
 * rail or background of its own (the issue's reopened visual correction).
 * It decides nothing about the plan
 * and resolves no locale key: the page hands it the name, the notes and the
 * two accessible labels.
 *
 * Notes that fit in two lines are shown whole. Longer ones are clamped to two
 * lines with an ellipsis, and the clamped text is a button that expands them;
 * pressing it again collapses them (`ExpandableNotes`, shared with each meal's
 * own notes, #3564). No notes means no notes area at all.
 */
export function NutritionPlanHeader({ name, notes, expandLabel, collapseLabel }: {
  name: string;
  notes: string | null | undefined;
  expandLabel: string;
  collapseLabel: string;
}) {
  return (
    <header style={styles.header}>
      <h2 style={styles.name}>{name}</h2>
      <ExpandableNotes notes={notes} expandLabel={expandLabel} collapseLabel={collapseLabel} style={styles.notes} />
    </header>
  );
}

const styles: Record<string, React.CSSProperties> = {
  header: {
    marginBottom: 20,
  },
  name: {
    margin: 0, fontSize: 20, fontWeight: 700, lineHeight: 1.25,
    color: memberTheme.title1, fontFamily: memberTheme.title1Font, overflowWrap: 'anywhere',
  },
  notes: {
    margin: '8px 0 0', fontSize: 14, lineHeight: 1.45, color: memberTheme.textSecondary,
  },
};
