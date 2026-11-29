'use client';

import { ExpandableNotes } from './ExpandableNotes';
import { memberTheme, sectionCardStyle } from '@/lib/memberChrome';

/**
 * #3491 — My Nutrition's plan header: the Assigned Nutrition Plan's name and
 * its Member Notes, in a Section Card marked by the Theme's accent (the
 * primary button colour) on its left edge. It decides nothing about the plan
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
    <section style={styles.card}>
      <h2 style={styles.name}>{name}</h2>
      <ExpandableNotes notes={notes} expandLabel={expandLabel} collapseLabel={collapseLabel} style={styles.notes} />
    </section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  card: {
    ...sectionCardStyle,
    borderLeftWidth: 4,
    borderLeftStyle: 'solid',
    borderLeftColor: memberTheme.primaryButton,
    padding: '16px 18px',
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
