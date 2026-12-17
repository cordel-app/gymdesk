// #4556 — a new Activity saved without touching its colour picker keeps the
// colour the picker showed, so the Calendar and the Edit form agree on it.
import { describe, expect, it } from 'vitest';
import {
  activityColorSwatch,
  DEFAULT_ACTIVITY_COLOR,
  newActivityFormDefaults,
} from '@/app/[locale]/activity-types/activityProfile';

describe('new activity default colour (#4556)', () => {
  it('starts the New form with the colour its picker displays', () => {
    const form = newActivityFormDefaults();
    expect(form.color).toBe(activityColorSwatch(form.color));
    expect(form.color).toBe(DEFAULT_ACTIVITY_COLOR);
  });

  it('saves that colour when the user does not change it', () => {
    const form = newActivityFormDefaults();
    // The page sends `color || null`: an untouched form must not send null.
    expect(form.color || null).toBe(DEFAULT_ACTIVITY_COLOR);
  });

  it('shows a saved colour as itself when the activity is reopened', () => {
    expect(activityColorSwatch('#ff5733')).toBe('#ff5733');
    expect(activityColorSwatch(DEFAULT_ACTIVITY_COLOR)).toBe(DEFAULT_ACTIVITY_COLOR);
  });
});
