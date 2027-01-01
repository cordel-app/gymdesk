'use client';

import { entryInputMode, fieldInvalid, typeInEntry, type EntryDraft, type EntryField } from '@/lib/exerciseLogEntry';
import { inputStyle, memberTheme } from '@/lib/memberChrome';

/** #4720 — one field of an exercise entry, filling the width its place in the form gives it. */
export function ExerciseEntryInput({ field, placeholder, draft, onChange, onEnter }: {
  field: EntryField;
  placeholder?: string;
  draft: EntryDraft;
  onChange: (draft: EntryDraft) => void;
  onEnter: () => void;
}) {
  const invalid = fieldInvalid(draft, field);
  return (
    <input
      type="text"
      inputMode={entryInputMode(field)}
      autoComplete="off"
      placeholder={placeholder}
      aria-invalid={invalid || undefined}
      value={draft[field] ?? ''}
      onChange={(e) => onChange(typeInEntry(draft, field, e.target.value))}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat) onEnter(); }}
      style={{
        ...inputStyle,
        // 16px: iOS zooms the page into an input with a smaller font.
        width: '100%', minWidth: 0, boxSizing: 'border-box', padding: '8px 6px', borderRadius: 6, fontSize: 16, textAlign: 'center',
        ...(invalid ? { border: `1px solid ${memberTheme.statusError}` } : {}),
      }}
    />
  );
}
