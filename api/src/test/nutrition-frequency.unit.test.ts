// #4699: the frequency list is one vocabulary; its mirrors must not drift from it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NUTRITION_FREQUENCIES, parseNutritionFrequency, storedNutritionFrequency } from '../domain/nutritionFrequency';

const ROOT = join(__dirname, '..', '..', '..');
const read = (...path: string[]) => readFileSync(join(ROOT, ...path), 'utf-8');
const listIn = (source: string) => [...source.slice(source.indexOf('FREQUENCIES = [')).split(']')[0].matchAll(/'([^']+)'/g)].map((m) => m[1]);

describe('nutrition frequencies', () => {
  it('are exactly seven, from every day to one day a week, the same in the migration and the Admin', () => {
    expect(NUTRITION_FREQUENCIES).toHaveLength(7);
    expect(listIn(read('api', 'src', 'infra', 'migrations', '591_nutrition_plan_frequencies.js'))).toEqual([...NUTRITION_FREQUENCIES]);
    expect(listIn(read('apps', 'admin', 'src', 'lib', 'nutritionFrequency.ts'))).toEqual([...NUTRITION_FREQUENCIES]);
  });

  it.each(['en', 'es', 'ca'])('have a distinct label in both apps in %s', (locale) => {
    const admin = JSON.parse(read('apps', 'admin', 'locales', 'base', `${locale}.json`)).nutrition_plan_templates;
    const member = JSON.parse(read('apps', 'member', 'locales', 'base', `${locale}.json`)).nutrition.goal_frequency;
    const labels = NUTRITION_FREQUENCIES.map((f) => admin[`tree_frequency_${f}`]);
    expect(new Set(labels.filter(Boolean)).size).toBe(7);
    expect(NUTRITION_FREQUENCIES.map((f) => member[f])).toEqual(labels);
    expect(Object.keys(member)).toHaveLength(7);
  });

  it('a request defaults to every day and refuses anything outside the list', () => {
    for (const none of [undefined, null, '', '  ']) expect(parseNutritionFrequency(none)).toEqual({ value: 'daily' });
    expect(parseNutritionFrequency(' 3_per_week ')).toEqual({ value: '3_per_week' });
    for (const bad of ['weekly', '7_per_week', 'Daily', 3, {}]) expect(parseNutritionFrequency(bad)).toHaveProperty('error');
  });

  it('a value stored before the list reads by the migration rule', () => {
    expect(['weekly', ' Weekly ', 'daily', '2_per_week', 'often', null, undefined].map(storedNutritionFrequency))
      .toEqual(['1_per_week', '1_per_week', 'daily', '2_per_week', 'daily', 'daily', 'daily']);
  });
});
