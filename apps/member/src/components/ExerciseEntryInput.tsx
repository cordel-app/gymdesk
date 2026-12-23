'use client';

import { ENTRY_INPUT_MODE, seriesValid, typeInEntry, type EntryDraft, type EntryField } from '@/lib/exerciseLogEntry';
import { inputStyle, memberTheme } from '@/lib/memberChrome';

/** #4720 — one compact Weight, Reps or Series field, the same for a planned and an added exercise. */
export function ExerciseEntryInput({ field, label, draft, onChange, onEnter }: {
  field: EntryField;
  label: string;
  draft: EntryDraft;
  onChange: (draft: EntryDraft) => void;
  onEnter: () => void;
}) {
  const invalid = field === 'series' && !seriesValid(draft.series);
  return (
    <input
      type="text"
      inputMode={ENTRY_INPUT_MODE[field]}
      autoComplete="off"
      aria-label={label}
      aria-invalid={invalid || undefined}
      value={draft[field]}
      onChange={(e) => onChange(typeInEntry(draft, field, e.target.value))}
      onKeyDown={(e) => { if (e.key === 'Enter') onEnter(); }}
      style={{
        ...inputStyle,
        width: field === 'weight' ? 54 : 40,
        minWidth: 0, boxSizing: 'border-box', padding: '6px 4px', borderRadius: 4, fontSize: 14, textAlign: 'center',
        ...(invalid ? { border: `1px solid ${memberTheme.statusError}` } : {}),
      }}
    />
  );
}
