// #3738: the Activity card's General field set, the Intensity slider's stops
// and the Center-dependent Space / Default Trainer selections.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  ACTIVITY_GENERAL_FIELDS,
  bufferFormValue,
  intensityFormValue,
  intensitySliderValue,
  intensityText,
  selectionsForCenter,
  totalReservedMinutes,
} from '../app/[locale]/activity-types/activityProfile';

describe('ACTIVITY_GENERAL_FIELDS', () => {
  it('orders Colour, Center, Space, Default Trainer as the issue asks', () => {
    const keys = ACTIVITY_GENERAL_FIELDS.map((f) => f.key);
    const at = (k: string) => keys.indexOf(k as any);
    expect(at('color')).toBeLessThan(at('default_center'));
    expect(at('default_center')).toBeLessThan(at('default_space'));
    expect(at('default_space')).toBeLessThan(at('default_trainer'));
    expect(keys.slice(-5)).toEqual(['color', 'location', 'default_center', 'default_space', 'default_trainer']);
  });

  it('puts the location (#3742) above the Center and the Space it governs', () => {
    const keys = ACTIVITY_GENERAL_FIELDS.map((f) => f.key);
    expect(keys.indexOf('location')).toBe(keys.indexOf('default_center') - 1);
    expect(keys.indexOf('default_center')).toBe(keys.indexOf('default_space') - 1);
  });

  it('is the one layout both halves of the card render', () => {
    const page = readFileSync(join(__dirname, '../app/[locale]/activity-types/page.tsx'), 'utf8');
    expect(page.match(/<ActivityGeneralLayout /g)).toHaveLength(2);
    expect(page).toContain('renderEditField(row, key, spec');
    expect(page).toContain('renderReadOnlyField(row, key, spec)');
  });
});

describe('#4063 — Status is the top-right Active / Inactive toggle', () => {
  const page = readFileSync(join(__dirname, '../app/[locale]/activity-types/page.tsx'), 'utf8');

  it('is no longer a General field, so neither half renders a Status dropdown', () => {
    expect(ACTIVITY_GENERAL_FIELDS.map((f) => f.key)).not.toContain('status');
    expect(page).not.toMatch(/value=\{editForm\.status\}/);
  });

  it('renders the shared StatusToggle at the top of both expanded bodies', () => {
    expect(page).toContain("import { StatusToggle } from '@/components/StatusToggle'");
    expect(page.match(/\{renderStatusToggle\(row\)\}/g)).toHaveLength(2);
  });

  it('sets the draft in Edit mode and persists through the same PUT otherwise', () => {
    expect(page).toContain('if (editingId === row.id) { setEditForm((f) => ({ ...f, status: next })); return; }');
    expect(page).toContain("body: JSON.stringify({ status: next, ...(confirmDiscontinue ? { confirm_discontinue: true } : {}) })");
  });

  it('keeps the discontinue confirmation (#2324) for a read-only deactivation', () => {
    expect(page).toContain("kind: 'status', row, events:");
    expect(page).toContain("discontinueConflict.kind === 'status') handleStatusChange(discontinueConflict.row, 'inactive', true)");
  });
});

describe('intensity slider', () => {
  it('maps N/A to stop 0 and the levels to themselves', () => {
    expect(intensitySliderValue('')).toBe(0);
    expect(intensitySliderValue(null)).toBe(0);
    expect(intensitySliderValue(3)).toBe(3);
    expect(intensitySliderValue('5')).toBe(5);
    expect(intensitySliderValue('9')).toBe(0);
  });

  it('writes N/A back as an unset value, never 0', () => {
    expect(intensityFormValue(0)).toBe('');
    expect(intensityFormValue(4)).toBe('4');
  });

  it('reads an unset intensity as N/A', () => {
    expect(intensityText(null, 'N/A')).toBe('N/A');
    expect(intensityText(2, 'N/A')).toBe('2');
  });
});

describe('selectionsForCenter', () => {
  const spaces = [{ id: 1, center_id: 10 }, { id: 2, center_id: 20 }];
  const form = { default_center_id: '10', default_space_id: '1', default_trainer_membership_id: '7' };

  it('clears a Space and a Default Trainer that the new Center does not offer', () => {
    expect(selectionsForCenter(form, '20', spaces, [8])).toEqual({
      default_center_id: '20', default_space_id: '', default_trainer_membership_id: '',
    });
  });

  it('keeps selections still valid for the new Center', () => {
    expect(selectionsForCenter({ ...form, default_space_id: '2' }, '20', spaces, [7, 8])).toEqual({
      default_center_id: '20', default_space_id: '2', default_trainer_membership_id: '7',
    });
  });

  it('leaves the trainer alone while the Center’s trainers are loading', () => {
    expect(selectionsForCenter(form, '20', spaces, null).default_trainer_membership_id).toBe('7');
  });

  it('narrows nothing when the Center is cleared', () => {
    expect(selectionsForCenter(form, '', spaces, [])).toEqual({ ...form, default_center_id: '' });
  });
});

describe('#4152 — Buffer Time and Total Reserved Time', () => {
  it('places Buffer Time immediately after Duration, then Total Reserved Time (read-only)', () => {
    const keys = ACTIVITY_GENERAL_FIELDS.map((f) => f.key);
    const at = keys.indexOf('duration_minutes');
    expect(keys.slice(at, at + 3)).toEqual(['duration_minutes', 'buffer_minutes', 'total_reserved_minutes']);
    expect(ACTIVITY_GENERAL_FIELDS.find((f) => f.key === 'total_reserved_minutes')?.readOnly).toBe(true);
  });

  it('recomputes Total Reserved Time from whatever the form holds', () => {
    expect(totalReservedMinutes('50', '10')).toBe(60);
    expect(totalReservedMinutes('50', '')).toBe(50);
    expect(totalReservedMinutes(45, 0)).toBe(45);
    expect(totalReservedMinutes('', '10')).toBeNull();
    expect(totalReservedMinutes('50', '-5')).toBeNull();
    expect(totalReservedMinutes('50', '2.5')).toBeNull();
  });

  it('reads a blank Buffer Time as 0 and refuses anything but a whole number', () => {
    expect(bufferFormValue('')).toBe(0);
    expect(bufferFormValue('15')).toBe(15);
    expect(bufferFormValue('-1')).toBeNull();
    expect(bufferFormValue('abc')).toBeNull();
  });
});
