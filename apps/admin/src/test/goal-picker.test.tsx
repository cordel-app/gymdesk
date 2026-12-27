// #4820 — the Personal Goal selector shows each goal's circular thumbnail and its target type.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { GoalPicker } from '@/components/personalGoals/GoalPicker';
import type { GoalOption } from '@/components/personalGoals/AssignedPersonalGoalForm';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';

const goals: GoalOption[] = [
  { id: 1, name: 'Relative strength', gym_id: 'g1', target_value: 100, target_unit: 'kg', target_type: 'absolute', image_url: 'https://cdn.test/goal-thumbnail.webp' },
  { id: 2, name: 'Weight Loss', gym_id: null, target_value: -3, target_unit: 'kg', target_type: 'relative', image_url: null },
];

function render(value: string, messages: typeof en = en) {
  const strings = messages.assigned_personal_goals as Record<string, string>;
  return renderToStaticMarkup(createElement(GoalPicker, {
    value, goals, labelledBy: 'goal-label', label: (key: string) => strings[key], onChange: () => {},
  }));
}

describe('GoalPicker (#4820)', () => {
  it('draws the goal thumbnail as a circle and the stored type, whatever the name says', () => {
    const html = render('1');
    expect(html).toContain('src="https://cdn.test/goal-thumbnail.webp');
    expect(html).toContain('border-radius:50%');
    expect(html).toContain('>Absolute<');
    expect(html).not.toContain('>Relative<');
  });

  it('falls back to the initial for a goal with no thumbnail, and still marks a System goal', () => {
    const html = render('2');
    expect(html).not.toContain('<img');
    expect(html).toContain('>W<');
    expect(html).toContain('Weight Loss (System)');
    expect(html).toContain('>Relative<');
  });

  it('localizes the type', () => {
    expect(render('2', es as unknown as typeof en)).toContain('>Relativo<');
    expect(render('1', es as unknown as typeof en)).toContain('>Absoluto<');
    expect(render('2', ca as unknown as typeof en)).toContain('>Relatiu<');
    expect(render('1', ca as unknown as typeof en)).toContain('>Absolut<');
  });

  it('is a labelled listbox trigger that reads the prompt while nothing is chosen', () => {
    const html = render('');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-labelledby="goal-label ');
    expect(html).toContain(en.assigned_personal_goals.choose_goal);
  });
});
