import { describe, expect, it } from 'vitest';
import {
  groupThemesBySection,
  initialExpandedThemeId,
  openSectionsAfterSave,
  themeSectionOf,
} from '../app/[locale]/themes/themeSections';

const theme = (id: string, over: Partial<{ is_base: boolean; is_gym_theme: boolean; assigned_center_count: number }> = {}) => ({
  id,
  is_base: false,
  is_gym_theme: false,
  assigned_center_count: 0,
  ...over,
});

describe('themeSectionOf (#4000)', () => {
  it('lists the gym default theme and a theme assigned to a Center under Active Plans', () => {
    expect(themeSectionOf(theme('a', { is_gym_theme: true }))).toBe('active');
    expect(themeSectionOf(theme('b', { assigned_center_count: 2 }))).toBe('active');
  });

  it('lists a Base Theme in use under Active Plans, not System Themes', () => {
    expect(themeSectionOf(theme('c', { is_base: true, is_gym_theme: true }))).toBe('active');
    expect(themeSectionOf(theme('d', { is_base: true, assigned_center_count: 1 }))).toBe('active');
  });

  it('lists unused gym themes under Gym Themes and unused Base Themes under System Themes', () => {
    expect(themeSectionOf(theme('e'))).toBe('gym');
    expect(themeSectionOf(theme('f', { is_base: true }))).toBe('system');
  });

  it('reads a missing center count as none', () => {
    expect(themeSectionOf({ id: 'g', is_base: false, is_gym_theme: false })).toBe('gym');
  });
});

describe('groupThemesBySection (#4000)', () => {
  it('puts every theme in exactly one section and the default first in Active Plans', () => {
    const themes = [
      theme('center', { assigned_center_count: 1 }),
      theme('base', { is_base: true }),
      theme('mine'),
      theme('default', { is_gym_theme: true }),
    ];
    const groups = groupThemesBySection(themes);
    expect(groups.active.map((th) => th.id)).toEqual(['default', 'center']);
    expect(groups.gym.map((th) => th.id)).toEqual(['mine']);
    expect(groups.system.map((th) => th.id)).toEqual(['base']);
    expect(groups.active.length + groups.gym.length + groups.system.length).toBe(themes.length);
  });
});

describe('initialExpandedThemeId (#4000)', () => {
  it('expands the gym default theme, or nothing when there is none', () => {
    expect(initialExpandedThemeId([theme('x'), theme('y', { is_gym_theme: true })])).toBe('y');
    expect(initialExpandedThemeId([theme('x')])).toBeNull();
  });
});

describe('openSectionsAfterSave (#4000)', () => {
  it('keeps the open sections and opens the one the edited theme now belongs to', () => {
    const next = openSectionsAfterSave(new Set(['gym'] as const), [theme('t', { assigned_center_count: 1 })], 't');
    expect([...next].sort()).toEqual(['active', 'gym']);
  });

  it('never closes a section', () => {
    const next = openSectionsAfterSave(new Set(['active', 'system'] as const), [theme('t')], 't');
    expect([...next].sort()).toEqual(['active', 'gym', 'system']);
  });
});
