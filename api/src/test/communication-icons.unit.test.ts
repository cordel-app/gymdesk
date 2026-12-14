// #3563 — the communication icon contract: the API's accepted set, the body
// judgement, and the two apps' identical copies of the drawings.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMMUNICATION_ICONS,
  communicationPayloadFields,
  isCommunicationIcon,
  parseCommunicationInput,
} from '../domain/staffCommunication';

const root = resolve(__dirname, '../../..');
const adminCopy = readFileSync(resolve(root, 'apps/admin/src/components/communicationIcons.tsx'), 'utf8');
const memberCopy = readFileSync(resolve(root, 'apps/member/src/components/communicationIcons.tsx'), 'utf8');

function declaredIds(src: string): string[] {
  const block = src.match(/COMMUNICATION_ICON_IDS = \[([\s\S]*?)\] as const/);
  if (!block) throw new Error('COMMUNICATION_ICON_IDS not found');
  return [...block[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

describe('communication icon set', () => {
  it('is 34 unique semantic ids, the #3563 ones first in their original order', () => {
    expect(COMMUNICATION_ICONS).toHaveLength(34);
    expect(new Set(COMMUNICATION_ICONS).size).toBe(34);
    expect(COMMUNICATION_ICONS[0]).toBe('info');
    expect(COMMUNICATION_ICONS[23]).toBe('yoga');
    // #4382: ten appended, so no stored id changes meaning or position.
    expect(COMMUNICATION_ICONS.slice(24)).toEqual([
      'megaphone', 'fire', 'lightning', 'gift', 'party_popper', 'thumbs_up',
      'swimming', 'weight_scale', 'sun', 'location_pin',
    ]);
  });

  it('the Admin and Members App copies are identical and declare the API set in order', () => {
    expect(memberCopy).toBe(adminCopy);
    expect(declaredIds(adminCopy)).toEqual([...COMMUNICATION_ICONS]);
  });

  it('draws every id, in currentColor, with no colour of its own', () => {
    for (const id of COMMUNICATION_ICONS) expect(adminCopy).toMatch(new RegExp(`\\n  ${id}: \\[`));
    expect(adminCopy).toContain('fill="currentColor"');
    expect(adminCopy).not.toMatch(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z])|rgb\(/);
  });
});

describe('parseCommunicationInput — icon', () => {
  const base = { title: 'Hi', message: 'There' };
  it('treats absent, null and empty as no icon', () => {
    for (const icon of [undefined, null, '']) {
      expect(parseCommunicationInput({ ...base, icon })).toEqual({ ok: true, title: 'Hi', message: 'There', icon: null });
    }
  });
  it('accepts every supported id and refuses anything else', () => {
    for (const icon of COMMUNICATION_ICONS) expect(parseCommunicationInput({ ...base, icon })).toMatchObject({ ok: true, icon });
    for (const icon of ['none', 'Dumbbell', 'rocket', 3, {}]) expect(parseCommunicationInput({ ...base, icon }).ok).toBe(false);
    expect(isCommunicationIcon('none')).toBe(false);
  });
  it('writes the icon into the payload only when one was chosen', () => {
    expect(communicationPayloadFields({ title: 'a', message: 'b', icon: null })).toEqual({ title: 'a', message: 'b' });
    expect(communicationPayloadFields({ title: 'a', message: 'b', icon: 'star' })).toEqual({ title: 'a', message: 'b', icon: 'star' });
  });
});
