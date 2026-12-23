import { describe, expect, it } from 'vitest';
import { UNSET_VALUE, assignmentName } from '../lib/assignedTrainingPlanDisplay';

// #4725 — the global list and the Member card show the stored name, and an unset one as a dash.

describe('assignmentName', () => {
  it('shows a stored name untouched', () => {
    expect(assignmentName('Mine [2026-10-31 - Open End]')).toBe('Mine [2026-10-31 - Open End]');
  });

  it.each([null, ''])('reads a name of %j as unset', (name) => {
    expect(assignmentName(name)).toBe(UNSET_VALUE);
  });
});
