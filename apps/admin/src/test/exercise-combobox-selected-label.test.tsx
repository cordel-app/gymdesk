// #3837 — a selected exercise the loaded options do not carry still reads by its name.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { ExerciseCombobox } from '@/components/ExerciseCombobox';

const options = [{ id: 1, name: 'Squat' }, { id: 2, name: 'Deadlift' }];
const base = { options, placeholder: 'Search exercise…', onChange: () => {} };
const render = (props: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(ExerciseCombobox, { ...base, value: null, ...props } as never));

describe('ExerciseCombobox selected label (#3837)', () => {
  it('names a selected option from the list', () => {
    const html = render({ value: 2, selectedLabel: 'Ignored' });
    expect(html).toContain('Deadlift');
    expect(html).not.toContain('Ignored');
  });

  it('names a selected exercise absent from the options with the caller label', () => {
    const html = render({ value: 99, selectedLabel: 'Bench Press', unresolvedLabel: 'Exercise unavailable' });
    expect(html).toContain('Bench Press');
    expect(html).not.toContain('Search exercise…');
  });

  it('shows the fallback when nothing names the selected exercise', () => {
    const html = render({ value: 99, selectedLabel: null, unresolvedLabel: 'Exercise unavailable' });
    expect(html).toContain('Exercise unavailable');
    expect(html).not.toContain('Search exercise…');
  });

  it('keeps the placeholder when nothing is selected', () => {
    expect(render({ value: null, selectedLabel: 'Bench Press' })).toContain('Search exercise…');
  });
});
