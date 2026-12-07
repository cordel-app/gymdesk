import { describe, expect, it } from 'vitest';
import {
  EMPTY_MEMBER_NOTES, applyMemberNotesValues, memberNotesInLocale, memberNotesPayload,
  memberNotesValues, setMemberNotesInLocale,
} from '@/lib/memberNotesTranslations';

// #4011 stage 2: the Member Notes follow the Description's language rules (#3604).
const LOCALES = { base: 'en', translatable: ['es', 'ca'] };
const SRC = { member_notes: 'Warm up', member_notes_translations: { es: { member_notes: 'Calienta' } } };

describe('memberNotesTranslations', () => {
  it('the textarea edits the selected language, showing the base text while it has none', () => {
    expect(memberNotesInLocale(SRC, 'es', LOCALES)).toBe('Calienta');
    expect(memberNotesInLocale(SRC, 'ca', LOCALES)).toBe('Warm up');
    expect(memberNotesInLocale(SRC, 'en', LOCALES)).toBe('Warm up');
    expect(setMemberNotesInLocale(SRC, 'ca', LOCALES, 'Escalfa').member_notes_translations.ca).toEqual({ member_notes: 'Escalfa' });
    expect(setMemberNotesInLocale(SRC, 'en', LOCALES, 'Stretch').member_notes).toBe('Stretch');
    // No locales yet: the base value.
    expect(setMemberNotesInLocale(SRC, 'es', null, 'X').member_notes).toBe('X');
  });

  it('the globe shows and applies every language', () => {
    expect(memberNotesValues('en', SRC)).toEqual({ en: 'Warm up', es: 'Calienta' });
    const next = applyMemberNotesValues(LOCALES, SRC, { en: 'A', es: '', ca: 'C' });
    expect(next).toEqual({ member_notes: 'A', member_notes_translations: { es: { member_notes: '' }, ca: { member_notes: 'C' } } });
  });

  it('the payload trims, nulls blank notes and always sends the map', () => {
    expect(memberNotesPayload(EMPTY_MEMBER_NOTES)).toEqual({ member_notes: null, member_notes_translations: {} });
    expect(memberNotesPayload({ member_notes: ' x ', member_notes_translations: { ca: { member_notes: ' y ' } } }))
      .toEqual({ member_notes: 'x', member_notes_translations: { ca: { member_notes: 'y' } } });
  });
});
