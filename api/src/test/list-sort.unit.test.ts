import { describe, expect, it } from 'vitest';
import { parseListSort } from '../domain/listSort';
import { TRAINING_PLAN_TEMPLATE_SORT } from '../domain/trainingPlanTemplateSort';

// #3697: one parser turns a clicked header into a safe ORDER BY.

describe('parseListSort (#3697)', () => {
  it('orders by the declared expression and breaks ties by id in the same direction', () => {
    expect(parseListSort({ sort: 'created_by', order: 'desc' }, TRAINING_PLAN_TEMPLATE_SORT))
      .toEqual({ key: 'created_by', direction: 'desc', orderBy: 'tpt.created_by DESC, tpt.id DESC' });
  });

  it('keeps reading the older dir parameter', () => {
    expect(parseListSort({ sort: 'status', dir: 'desc' }, TRAINING_PLAN_TEMPLATE_SORT).direction).toBe('desc');
  });

  it('falls back to the default for an unknown key or direction, never interpolating input', () => {
    const parsed = parseListSort({ sort: 'tpt.id; DROP TABLE x', order: 'sideways' }, TRAINING_PLAN_TEMPLATE_SORT);
    expect(parsed).toEqual({ key: 'name', direction: 'asc', orderBy: 'tpt.name ASC, tpt.id ASC' });
    expect(parseListSort({ sort: 'constructor' }, TRAINING_PLAN_TEMPLATE_SORT).key).toBe('name');
  });
});
