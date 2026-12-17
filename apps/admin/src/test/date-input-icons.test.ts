import { describe, expect, it } from 'vitest';
import { DATE_INPUT_ICON_CSS, FORM_CONTROL_THEME_CSS } from '../components/formChrome';

// #4555 — the calendar/clock icon of a date or time input follows the input's
// own text colour (the Theme's Input Text), never a fixed browser glyph colour.

function indicatorRule(): string {
  const m = DATE_INPUT_ICON_CSS.match(/input\[type="time"\]::-webkit-calendar-picker-indicator \{([^}]*)\}/);
  expect(m).not.toBeNull();
  return m![1];
}

describe('#4555 date and time input icons', () => {
  it('paints the picker icon in the input text colour', () => {
    const rule = indicatorRule();
    expect(rule).toContain('background-color: currentColor');
    expect(rule).toContain('mask:');
    expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it('is mounted with the rest of the form-control theme', () => {
    expect(FORM_CONTROL_THEME_CSS).toContain(DATE_INPUT_ICON_CSS);
  });

  it('gives date types a calendar and time a clock, and leaves a list input alone', () => {
    expect(DATE_INPUT_ICON_CSS).toMatch(/input\[type="date"\][^{]*\{\s*--gd-picker-icon: url\("data:image\/svg\+xml,[^"]*rect/);
    expect(DATE_INPUT_ICON_CSS).toMatch(/input\[type="time"\]::-webkit-calendar-picker-indicator \{\s*--gd-picker-icon: url\("data:image\/svg\+xml,[^"]*circle/);
    expect(DATE_INPUT_ICON_CSS).not.toMatch(/(^|\n|,\s*)input::-webkit-calendar-picker-indicator/);
  });
});
