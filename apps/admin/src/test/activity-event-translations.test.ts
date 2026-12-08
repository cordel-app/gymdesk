import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * #4062 — an Activity's and a Calendar Event's Name and Description are edited
 * through the one multilingual control (the input shows one language, the globe
 * opens every language in the shared `FieldTranslationsModal`), and both forms
 * send the `translations` map they were seeded with, so a save never clears a
 * language it did not show.
 */
const APP = join(__dirname, '..', 'app', '[locale]');
const read = (p: string) => readFileSync(join(APP, p), 'utf8');

describe('multilingual Activity and Calendar Event texts (#4062)', () => {
  it('the shared control renders the shared globe and modal', () => {
    const src = readFileSync(join(__dirname, '..', 'components', 'MultilingualTextControl.tsx'), 'utf8');
    expect(src).toContain('<GlobeButton');
    expect(src).toContain('<FieldTranslationsModal');
  });

  it('the Activity form edits Name and Description through it and sends the map', () => {
    const src = read('activity-types/page.tsx');
    expect(src).toContain('<MultilingualTextControl id={id} field="name"');
    expect(src).toContain('<MultilingualTextControl id={id} field="description"');
    expect(src.match(/translations: toTranslationsPayload\(/g)?.length).toBe(2);
  });

  it('the Calendar Event panel edits the title and description through it and the page sends the map', () => {
    const panel = read('calendar/EventDetailsPanel.tsx');
    expect(panel).toContain('field="name"');
    expect(panel).toContain('field="description"');
    expect(read('calendar/page.tsx')).toContain('translations: toTranslationsPayload(form.tr)');
  });
});
