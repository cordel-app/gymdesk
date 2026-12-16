import { describe, expect, it } from 'vitest';
import { appendListSortParams, ariaSort, nextSort, sortIndicator } from '../lib/listSort';
import { templateColumnSortKey } from '../app/[locale]/training-plan-templates/trainingPlanTemplateList';
import { LIST_COLUMNS } from '../app/[locale]/training-plan-templates/TemplateRowCells';
import {
  BASE_TRAINING_PLAN_TEMPLATE_SORT, TRAINING_PLAN_TEMPLATE_SORT,
} from '../../../../api/src/domain/trainingPlanTemplateSort';
import { workoutTemplateColumnSortKey } from '../app/[locale]/workout-templates/workoutTemplateList';
import { LIST_COLUMNS as WT_LIST_COLUMNS } from '../app/[locale]/workout-templates/WorkoutTemplateRowCells';
import {
  BASE_WORKOUT_TEMPLATE_SORT, WORKOUT_TEMPLATE_SORT,
} from '../../../../api/src/domain/workoutTemplateSort';
import { nutritionPlanTemplateColumnSortKey } from '../app/[locale]/nutrition/nutrition-plan-templates/nutritionPlanTemplateList';
import {
  DEFAULT_ASSIGNED_NUTRITION_PLAN_SORT, assignedNutritionPlanColumnSortKey,
} from '../app/[locale]/nutrition/nutrition-plans/nutritionPlanList';
import {
  ASSIGNED_NUTRITION_PLAN_SORT, BASE_NUTRITION_PLAN_TEMPLATE_SORT, NUTRITION_PLAN_TEMPLATE_SORT,
} from '../../../../api/src/domain/nutritionPlanSort';
import {
  DEFAULT_NUTRITION_LIBRARY_SORT, NUTRITION_LIBRARY_SORT_KEYS,
} from '../components/nutritionLibrary/nutritionLibrarySort';
import { DEFAULT_BASE_MEAL_SORT, baseMealColumnSortKey } from '../app/[locale]/cordel/base-meals/baseMealList';
import { BASE_MEAL_SORT, BASE_NUTRITION_LIBRARY_SORT, NUTRITION_LIBRARY_SORT } from '../../../../api/src/domain/nutritionLibrarySort';
import {
  DEFAULT_EXERCISE_SORT, exerciseColumnSortKey, exerciseListQuery, exerciseSortKeys,
} from '../components/exercises/exerciseListSort';
import { EMPTY_EXERCISE_FILTER } from '../lib/exerciseFilters';
import { BASE_EXERCISE_SORT, EXERCISE_SORT } from '../../../../api/src/domain/exerciseSort';
import { DEFAULT_PRODUCT_SORT, productColumnSortKey, productListQuery } from '../components/products/productListSort';
import { BASE_PRODUCT_SORT, PRODUCT_SORT } from '../../../../api/src/domain/productSort';

// #3697: the Billing Events header pattern (#3638), shared by every list whose
// headers sort. The API orders the rows; the page only decides what it asks for.

describe('shared list sort (#3697)', () => {
  it('reverses the active column and starts another one ascending', () => {
    const byName = { key: 'name', direction: 'asc' } as const;
    expect(nextSort(byName, 'name')).toEqual({ key: 'name', direction: 'desc' });
    expect(nextSort({ key: 'name', direction: 'desc' }, 'days')).toEqual({ key: 'days', direction: 'asc' });
  });

  it('shows the direction on the active header only', () => {
    const sort = { key: 'days', direction: 'desc' } as const;
    expect(sortIndicator(sort, 'days')).toBe('▼');
    expect(sortIndicator(sort, 'name')).toBeNull();
    expect(ariaSort(sort, 'days')).toBe('descending');
    expect(ariaSort(sort, 'name')).toBeUndefined();
  });

  it('asks the API with sort and order', () => {
    const p = new URLSearchParams('name=leg');
    appendListSortParams(p, { key: 'created_at', direction: 'desc' });
    expect(p.toString()).toBe('name=leg&sort=created_at&order=desc');
  });
});

describe('Training Plan Template headers (#3697)', () => {
  const titled = LIST_COLUMNS.filter((c) => c.labelKey).map((c) => c.key);

  it('makes every titled column sortable on the gym list, with the keys the API sorts by', () => {
    const keys = titled.map((k) => templateColumnSortKey(k, 'gym'));
    expect(keys.every((k) => k !== null)).toBe(true);
    expect([...keys].sort()).toEqual(Object.keys(TRAINING_PLAN_TEMPLATE_SORT.columns).sort());
  });

  it('does not offer Source on the Base list, where every row is a System template', () => {
    expect(templateColumnSortKey('source', 'base')).toBeNull();
    const keys = titled.map((k) => templateColumnSortKey(k, 'base')).filter((k) => k !== null);
    expect([...keys].sort()).toEqual(Object.keys(BASE_TRAINING_PLAN_TEMPLATE_SORT.columns).sort());
  });

  it('leaves the chevron and actions columns as plain headers', () => {
    expect(templateColumnSortKey('expand', 'gym')).toBeNull();
    expect(templateColumnSortKey('actions', 'gym')).toBeNull();
  });
});

describe('Workout Template headers (#3697 stage 2)', () => {
  const titled = WT_LIST_COLUMNS.filter((c) => c.labelKey).map((c) => c.key);

  it('makes every titled column sortable on the gym list, with the keys the API sorts by', () => {
    const keys = titled.map((k) => workoutTemplateColumnSortKey(k, 'gym'));
    expect(keys.every((k) => k !== null)).toBe(true);
    expect([...keys].sort()).toEqual(Object.keys(WORKOUT_TEMPLATE_SORT.columns).sort());
  });

  it('does not offer Source on the Base list, where every row is a System template', () => {
    expect(workoutTemplateColumnSortKey('source', 'base')).toBeNull();
    const keys = titled.map((k) => workoutTemplateColumnSortKey(k, 'base')).filter((k) => k !== null);
    expect([...keys].sort()).toEqual(Object.keys(BASE_WORKOUT_TEMPLATE_SORT.columns).sort());
  });

  it('leaves the chevron and actions columns as plain headers', () => {
    expect(workoutTemplateColumnSortKey('expand', 'gym')).toBeNull();
    expect(workoutTemplateColumnSortKey('actions', 'base')).toBeNull();
  });
});

describe('Nutrition Plan headers (#3697 stage 3)', () => {
  // The titled columns of the three lists, in their pages' order.
  const templateColumns = ['name', 'description', 'days', 'created_at', 'created_by', 'source', 'status'];
  const planColumns = ['name', 'member', 'days', 'start_date', 'end_date', 'created_at', 'created_by', 'status'];

  it('sorts every titled template column on the gym list, with the keys the API sorts by', () => {
    const keys = templateColumns.map((k) => nutritionPlanTemplateColumnSortKey(k, 'gym'));
    expect(keys.every((k) => k !== null)).toBe(true);
    expect([...keys].sort()).toEqual(Object.keys(NUTRITION_PLAN_TEMPLATE_SORT.columns).sort());
  });

  it('does not offer Source on the Base list', () => {
    expect(nutritionPlanTemplateColumnSortKey('source', 'base')).toBeNull();
    const keys = templateColumns.map((k) => nutritionPlanTemplateColumnSortKey(k, 'base')).filter((k) => k !== null);
    expect([...keys].sort()).toEqual(Object.keys(BASE_NUTRITION_PLAN_TEMPLATE_SORT.columns).sort());
  });

  it('sorts every titled Assigned Nutrition Plan column, newest first by default', () => {
    const keys = planColumns.map((k) => assignedNutritionPlanColumnSortKey(k));
    expect([...keys].sort()).toEqual(Object.keys(ASSIGNED_NUTRITION_PLAN_SORT.columns).sort());
    expect(DEFAULT_ASSIGNED_NUTRITION_PLAN_SORT).toEqual({
      key: ASSIGNED_NUTRITION_PLAN_SORT.defaultKey, direction: ASSIGNED_NUTRITION_PLAN_SORT.defaultDirection,
    });
    expect(assignedNutritionPlanColumnSortKey('expand')).toBeNull();
    expect(assignedNutritionPlanColumnSortKey('actions')).toBeNull();
  });
});

describe('Nutrition Library and Base Meal headers (#3697 stage 4)', () => {
  it('sorts the Nutrition Library by the keys the API sorts by', () => {
    expect([...NUTRITION_LIBRARY_SORT_KEYS].sort()).toEqual(Object.keys(NUTRITION_LIBRARY_SORT.columns).sort());
    expect(DEFAULT_NUTRITION_LIBRARY_SORT.key).toBe(NUTRITION_LIBRARY_SORT.defaultKey);
    expect([...NUTRITION_LIBRARY_SORT_KEYS].sort()).toEqual(Object.keys(BASE_NUTRITION_LIBRARY_SORT.columns).sort());
    expect(DEFAULT_NUTRITION_LIBRARY_SORT.key).toBe(BASE_NUTRITION_LIBRARY_SORT.defaultKey);
  });

  it('sorts every titled Base Meal column and opens in the meal order', () => {
    const titled = ['name', 'description', 'created_at', 'created_by', 'status'];
    const keys = titled.map((k) => baseMealColumnSortKey(k));
    expect(keys.every((k) => k !== null)).toBe(true);
    // `position` is the API's default and no header's.
    expect([...keys, 'position'].sort()).toEqual(Object.keys(BASE_MEAL_SORT.columns).sort());
    expect(DEFAULT_BASE_MEAL_SORT.key).toBe(BASE_MEAL_SORT.defaultKey);
    expect(baseMealColumnSortKey('actions')).toBeNull();
  });
});

describe('Exercise headers (#3697 stage 5)', () => {
  it('sorts every single-valued gym Exercises column by a key the API sorts by', () => {
    const titled = ['name', 'description', 'created_at', 'created_by', 'type', 'status'];
    const keys = titled.map((k) => exerciseColumnSortKey(k, 'gym'));
    expect(keys.every((k) => k !== null)).toBe(true);
    expect([...keys].sort()).toEqual(Object.keys(EXERCISE_SORT.columns).sort());
    // A list of muscle labels has no single value to order by.
    expect(exerciseColumnSortKey('primary_muscles', 'gym')).toBeNull();
    expect(exerciseColumnSortKey('actions', 'gym')).toBeNull();
    expect(DEFAULT_EXERCISE_SORT.key).toBe(EXERCISE_SORT.defaultKey);
  });

  it('offers no Source sort on Base Exercises and matches the API spec', () => {
    expect(exerciseColumnSortKey('type', 'base')).toBeNull();
    expect([...exerciseSortKeys('base')].sort()).toEqual(Object.keys(BASE_EXERCISE_SORT.columns).sort());
  });

  it('sends the toolbar filters together with the clicked header', () => {
    const query = exerciseListQuery({ ...EMPTY_EXERCISE_FILTER, q: 'press', status: 'active' }, { key: 'created_at', direction: 'desc' });
    const params = new URLSearchParams(query.slice(1));
    expect(params.get('q')).toBe('press');
    expect(params.get('status')).toBe('active');
    expect(params.get('sort')).toBe('created_at');
    expect(params.get('order')).toBe('desc');
  });
});

describe('Product headers (#3697 stage 6)', () => {
  const titled = ['name', 'type', 'units', 'price', 'tax_rate', 'frequency', 'created_by', 'created_at', 'status', 'enrollment_status'];

  it('sorts every titled gym Products column by a key the API sorts by', () => {
    const keys = titled.map((k) => productColumnSortKey(k, 'gym'));
    expect(keys.every((k) => k !== null)).toBe(true);
    // #3990: the API's `position` key (the custom order) is the opening order, offered by no header.
    expect([...keys, 'position'].sort()).toEqual(Object.keys(PRODUCT_SORT.columns).sort());
    expect(productColumnSortKey('actions', 'gym')).toBeNull();
    expect(DEFAULT_PRODUCT_SORT.gym.key).toBe(PRODUCT_SORT.defaultKey);
    expect(sortIndicator(DEFAULT_PRODUCT_SORT.gym, 'name')).toBeNull();
  });

  it('offers no Tax Rate sort on Base Products and matches the API spec', () => {
    expect(productColumnSortKey('tax_rate', 'base')).toBeNull();
    const keys = titled.map((k) => productColumnSortKey(k, 'base')).filter((k) => k !== null);
    expect([...keys].sort()).toEqual(Object.keys(BASE_PRODUCT_SORT.columns).sort());
    expect(DEFAULT_PRODUCT_SORT.base.key).toBe(BASE_PRODUCT_SORT.defaultKey);
  });

  it('sends the toolbar filters together with the clicked header, skipping blank ones', () => {
    const params = new URLSearchParams(productListQuery({ type: '', status: 'active', q: ' locker ' }, { key: 'price', direction: 'desc' }).slice(1));
    expect(params.get('type')).toBeNull();
    expect(params.get('status')).toBe('active');
    expect(params.get('q')).toBe('locker');
    expect(params.get('sort')).toBe('price');
    expect(params.get('order')).toBe('desc');
  });
});
