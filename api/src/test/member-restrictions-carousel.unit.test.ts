import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { completionActions, itemsToMark, sectionLevel, type CompletionLevel } from '../../../apps/member/src/lib/nutritionCompletion';
import { frequencyLabel, goalDetail } from '../../../apps/member/src/lib/nutritionFood';

// #4702 — My Nutrition's Dietary Restrictions: a carousel completed as one section.
// CI runs `npm test` in api/ only, hence this file.
const root = join(__dirname, '../../../apps/member');
const page = readFileSync(join(root, 'src/app/[locale]/nutrition/page.tsx'), 'utf8');
const section = page.slice(page.indexOf('<div style={styles.restrictionsHead}>'), page.indexOf('const INDICATOR_COLORS'));
const goalsSection = page.slice(page.indexOf("t('nutrition.goals')"), page.indexOf('<div style={styles.restrictionsHead}>'));

describe('sectionLevel (#4702)', () => {
  it.each<[CompletionLevel[], CompletionLevel]>([
    [[], undefined],
    [['done', 'done'], 'done'],
    [['partial', 'partial'], 'partial'],
    [['done', 'partial'], 'partial'],
    [['done', undefined], undefined],
    [['partial', undefined], undefined],
  ])('%j reads as %s', (levels, expected) => {
    expect(sectionLevel(levels)).toBe(expected);
  });

  it('keeps both actions while a restriction is untouched, and none once all are done or on a future day', () => {
    const today = '2026-12-22';
    expect(completionActions('restriction', sectionLevel(['done', undefined]), today, today)).toMatchObject({ showMarkDone: true, showPartiallyDone: true });
    expect(completionActions('restriction', sectionLevel(['done', 'done']), today, today)).toMatchObject({ showMarkDone: false, showPartiallyDone: false });
    expect(completionActions('restriction', undefined, '2026-12-23', today)).toMatchObject({ showMarkDone: false, showPartiallyDone: false });
  });
});

describe('itemsToMark (#4702)', () => {
  const items = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const levels: Record<number, CompletionLevel> = { 1: 'done', 2: 'partial' };
  const ids = (target: 'partial' | 'done') => itemsToMark(items, (id) => levels[id], target).map((i) => i.id);

  it('raises everything not yet done on Fully Done', () => expect(ids('done')).toEqual([2, 3]));
  it('touches only the unmarked ones on Partially Done, never lowering a level', () => expect(ids('partial')).toEqual([3]));
});

describe('Dietary Restrictions section (#4702)', () => {
  it('shows the shared frequency and the completion actions above the carousel', () => {
    const at = (needle: string) => { const i = section.indexOf(needle); expect(i, needle).toBeGreaterThan(-1); return i; };
    const carousel = at('<BlockExerciseCarousel');
    expect(at('{restrictionsFrequency}</p>')).toBeLessThan(carousel);
    expect(at("headerActions('restriction'")).toBeLessThan(carousel);
  });

  it('repeats neither the frequency nor an action on a card', () => {
    const cards = section.slice(section.indexOf('cards={'));
    expect(cards).toContain('<NutritionItemRow');
    expect(cards).not.toMatch(/requency|<button|detail=/);
  });

  it("uses the same header actions as a meal", () => {
    expect(page).toContain("headerActions('meal'");
  });
});

describe('Nutrition frequencies (#4702)', () => {
  const messages = JSON.parse(readFileSync(join(root, 'locales/base/en.json'), 'utf8'));
  const t = (key: string) => key.split('.').reduce((node: any, part) => node?.[part], messages) ?? key;

  it('labels the configured value', () => {
    expect(frequencyLabel(t, '3_per_week')).toBe('3 days a week');
    expect(frequencyLabel(t, 'daily')).toBe('Every day');
  });

  it("puts each goal's own frequency under its item", () => {
    expect(goalDetail(t, { quantity: null, unit: null, frequency: '2_per_week' })).toBe('2 days a week');
    expect(goalsSection).toContain('detail={goalDetail(t, g)}');
  });
});
