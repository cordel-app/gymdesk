'use client';

import React from 'react';
import { ExerciseCombobox } from '@/components/ExerciseCombobox';
import { MemberAvatar } from '@/components/MemberAvatar';
import { formControlStyle } from '@/components/formChrome';
import { listNameBadgeStyle } from '@/components/listChrome';
import type { GoalOption } from './AssignedPersonalGoalForm';

const PICKER_AVATAR_SIZE = 24;

/** A form control's box, with the option inside it pushed to both edges. */
const triggerStyle: React.CSSProperties = {
  ...formControlStyle, display: 'flex', justifyContent: 'space-between', maxWidth: '100%', textAlign: 'left',
};

/** The type's chip: the surrounding text's own colour, so it reads on the trigger, the panel and any Theme. */
const typeChipStyle: React.CSSProperties = {
  ...listNameBadgeStyle, marginLeft: 0, color: 'inherit', background: 'transparent',
  border: '1px solid var(--gd-input-border, #d1d5db)', whiteSpace: 'nowrap',
};

/**
 * #4820 — the Personal Goal selector of an assignment: the app's searchable
 * picker with each goal's circular thumbnail (its initial when it has none) and
 * a chip saying whether its target is Relative or Absolute. The type is the
 * catalogue row's own `target_type`, never read from the name or the unit.
 */
export function GoalPicker({ value, goals, labelledBy, label, onChange }: {
  /** The form's value: the goal's id as a string, `''` for none. */
  value: string;
  goals: GoalOption[];
  labelledBy: string;
  label: (key: string) => string;
  onChange: (id: string) => void;
}) {
  const options = goals.map((g) => ({
    ...g,
    name: g.gym_id === null ? `${g.name} (${label('ownership_system')})` : g.name,
  }));
  return (
    <ExerciseCombobox
      value={value === '' ? null : Number(value)}
      options={options}
      placeholder={label('choose_goal')}
      labelledBy={labelledBy}
      triggerStyle={triggerStyle}
      autoFocus
      onChange={(goal) => onChange(String(goal.id))}
      onClear={() => onChange('')}
      renderLeading={(goal) => (
        <MemberAvatar name={goal.name} imageUrl={goal.image_url} stamp={goal.image_stamp} size={PICKER_AVATAR_SIZE} />
      )}
      renderTrailing={(goal) => (
        <span style={typeChipStyle}>
          {label(goal.target_type === 'relative' ? 'goal_type_relative' : 'goal_type_absolute')}
        </span>
      )}
    />
  );
}
