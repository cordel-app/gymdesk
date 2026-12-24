import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { EQUIPMENT_VALUES, editorEquipmentChoices, equipmentLabel, equipmentLabelKey } from '../lib/exerciseEquipment';

const root = path.resolve(__dirname, '../../../..');
const read = (p: string) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));

describe('equipment labels (#2404)', () => {
  it('every catalogue value has a label in en/es/ca, in both apps', () => {
    for (const l of ['en', 'es', 'ca']) {
      const admin = read(`apps/admin/locales/base/${l}.json`).exercises;
      const member = read(`apps/member/locales/base/${l}.json`).exercise_media;
      for (const v of EQUIPMENT_VALUES) {
        const k = equipmentLabelKey(v)!;
        expect(admin[k], `admin ${l}:${v}`).toBeTruthy();
        expect(member[k], `member ${l}:${v}`).toBeTruthy();
      }
    }
  });
  it('unknown values fall back to the humanised value, never empty', () => {
    expect(equipmentLabel('sled', () => 'x', (v) => `H:${v}`)).toBe('H:sled');
    expect(equipmentLabel('body only', (k) => k, (v) => v)).toBe('equipment_body_only');
  });
});

describe('Smith Machine (#4065)', () => {
  it('is a System equipment value labelled in en/es/ca', () => {
    expect(EQUIPMENT_VALUES).toContain('smith machine');
    const names: Record<string, string> = { en: 'Smith Machine', es: 'Máquina Multipower', ca: 'Màquina Multipower' };
    for (const l of ['en', 'es', 'ca']) {
      expect(read(`apps/admin/locales/base/${l}.json`).exercises.equipment_smith_machine).toBe(names[l]);
      expect(read(`apps/member/locales/base/${l}.json`).exercise_media.equipment_smith_machine).toBe(names[l]);
    }
  });
  it('the editor offers it before any exercise holds it, each value once', () => {
    expect(editorEquipmentChoices([])).toContain('smith machine');
    const choices = editorEquipmentChoices(['Machine', 'sled', 'smith machine']);
    expect(choices.filter((v) => v.toLowerCase() === 'smith machine')).toHaveLength(1);
    expect(choices).toContain('Machine');
    expect(choices).not.toContain('machine');
    expect(choices).toContain('sled');
  });
});

describe('Bench (#4739)', () => {
  it('is one stored equipment value the editor offers, labelled in en/es/ca in both apps', () => {
    expect(editorEquipmentChoices([]).filter((v) => v === 'bench')).toHaveLength(1);
    const names: Record<string, string> = { en: 'Bench', es: 'Banco', ca: 'Banc' };
    for (const l of ['en', 'es', 'ca']) {
      const admin = read(`apps/admin/locales/base/${l}.json`).exercises;
      expect(equipmentLabel('bench', (k) => admin[k], (v) => `unlabelled:${v}`)).toBe(names[l]);
      expect(read(`apps/member/locales/base/${l}.json`).exercise_media.equipment_bench).toBe(names[l]);
    }
  });
});
