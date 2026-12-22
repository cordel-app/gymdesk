'use client';

import { ExerciseCombobox } from '@/components/ExerciseCombobox';
import { MemberAvatar } from '@/components/MemberAvatar';
import { primaryBtnSmall } from '@/components/ui';

/** A catalogue entry as the picker offers it. */
export interface CatalogueOption {
  id: number;
  name: string;
  imageUrl: string | null;
  /** Cache-busts the image after a replacement. */
  stamp?: string | null;
}

const PICKER_AVATAR_SIZE = 24;

/**
 * The one catalogue selector of a Nutrition Plan: Base Meals (#3328), Dietary Restriction foods
 * and Nutrition Goals (#4699). The app's searchable tree picker with each entry's circular
 * thumbnail left of its name. The thumbnail is not interactive: a press on an option picks it.
 * `current` keeps a stored entry the catalogue no longer offers readable in the trigger.
 */
export function CataloguePicker({ value, options, current, placeholder, onChange }: {
  value: number | null;
  options: CatalogueOption[];
  current?: CatalogueOption | null;
  placeholder: string;
  onChange: (id: number) => void;
}) {
  const offered = current && !options.some((o) => o.id === current.id) ? [...options, current] : options;
  return (
    <ExerciseCombobox
      value={value}
      options={offered}
      placeholder={placeholder}
      onChange={(opt) => onChange(opt.id)}
      renderLeading={(opt) => (
        <MemberAvatar name={opt.name} imageUrl={opt.imageUrl} stamp={opt.stamp} size={PICKER_AVATAR_SIZE} />
      )}
    />
  );
}

/**
 * #4699: the one way to add an entry to a Nutrition Plan — the selector, and its action button
 * beside it on the left (#3482), never pushed to the far edge by a full-width picker.
 */
export function CatalogueAddRow({ picker, label, adding, onAdd }: {
  picker: React.ReactNode;
  label: string;
  adding: boolean;
  onAdd: () => void;
}) {
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
      <div style={{ flex: '0 1 320px', minWidth: 0 }}>{picker}</div>
      <button type="button" onClick={onAdd} disabled={adding} style={primaryBtnSmall()}>{label}</button>
    </div>
  );
}
