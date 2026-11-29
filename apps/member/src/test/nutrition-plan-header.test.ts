import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #3491 — My Nutrition reads: progress cards → day selector → plan header →
// MEALS → Nutrition Goals → Dietary Restrictions. No component-test infra here
// (no jsdom), so the page's order is pinned by scanning its source.
const SRC = join(__dirname, '..');
const page = readFileSync(join(SRC, 'app', '[locale]', 'nutrition', 'page.tsx'), 'utf-8');
const header = readFileSync(join(SRC, 'components', 'NutritionPlanHeader.tsx'), 'utf-8');
const notes = readFileSync(join(SRC, 'components', 'ExpandableNotes.tsx'), 'utf-8');

describe('My Nutrition layout (#3491)', () => {
  it('orders the sections as the design does', () => {
    const at = (needle: string) => {
      const i = page.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    const order = [
      at('<TrainingSummaryCards'),
      at('styles.weekCard'),
      at('<NutritionPlanHeader'),
      at("t('nutrition.meals_title')"),
      at("t('nutrition.goals')"),
      at("t('nutrition.restrictions')"),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('no longer titles the meals with the selected date', () => {
    expect(page).not.toMatch(/<h2[^>]*>\{dayText\(locale, selectedDate/);
  });

  it('feeds the header the plan in force on the selected day, with its Member Notes', () => {
    expect(page).toMatch(/<NutritionPlanHeader name=\{shown\.name\} notes=\{shown\.member_notes\}/);
  });

  it('clamps notes to two lines and toggles them with a button, rendering nothing without notes', () => {
    expect(header).toContain('<ExpandableNotes notes={notes}');
    expect(notes).toContain('WebkitLineClamp: 2');
    expect(notes).toContain('aria-expanded={expanded}');
    expect(notes).toContain('if (!text) return null;');
  });

  it('draws the plan name and notes on the page background, with no card frame', () => {
    expect(header).not.toContain('sectionCardStyle');
    const style = header.slice(header.indexOf('const styles'));
    expect(style).not.toMatch(/background|border|borderRadius|padding/);
  });

  it('has its labels in every locale', () => {
    for (const loc of ['en', 'es', 'ca']) {
      const msgs = JSON.parse(readFileSync(join(SRC, '..', 'locales', 'base', `${loc}.json`), 'utf-8'));
      for (const k of ['meals_title', 'plan_notes_expand', 'plan_notes_collapse']) {
        expect(msgs.nutrition[k], `${loc} ${k}`).toBeTruthy();
      }
    }
  });
});

// #3564 — each meal's own notes sit under the meal's name, in the meal header on
// the page background, through the same two-line clamp; the foods' grey card
// holds the carousel alone and is not rendered for a meal with no foods.
describe('My Nutrition meal notes (#3564)', () => {
  const mealBlock = page.slice(page.indexOf('<div style={styles.mealHead}>'), page.indexOf("t('nutrition.goals')"));

  it('renders the notes right under the meal name, inside the header', () => {
    const name = mealBlock.indexOf('<h3 style={styles.mealName}>');
    const meal = mealBlock.indexOf('<ExpandableNotes notes={meal.notes}');
    const card = mealBlock.indexOf('<div style={styles.mealCard}>');
    expect(name).toBeGreaterThan(-1);
    expect(meal).toBeGreaterThan(name);
    expect(card).toBeGreaterThan(meal);
  });

  it('no longer renders the notes inside the foods card', () => {
    const card = mealBlock.slice(mealBlock.indexOf('<div style={styles.mealCard}>'));
    expect(card).not.toContain('meal.notes');
    expect(page).toContain('{meal.items.length > 0 && (');
  });

  it('gives the notes no background, border or card of their own', () => {
    const style = page.match(/mealNotes:\s*\{[^}]*\}/)?.[0] ?? '';
    expect(style).toBeTruthy();
    expect(style).not.toMatch(/background|border|padding/);
  });

  it('expands from the text itself, with no separate button, and only when clamped', () => {
    expect(notes).toMatch(/overflows \|\| expanded \?/);
    expect(notes).toContain("whiteSpace: 'pre-wrap'");
    expect(notes).toContain('ResizeObserver');
  });
});
