import { describe, expect, it } from 'vitest';
import { emptyIbanGroups, joinIbanGroups, pasteIban, typeIbanGroup } from '@/app/[locale]/finance/suppliers/ibanGroups';

// #4883 — which box each character of an IBAN goes in.
const SPANISH = ['ES91', '2100', '0418', '4502', '0005', '1332'];
const empty = emptyIbanGroups();

describe('pasting an IBAN', () => {
  it.each([
    'ES9121000418450200051332', 'es91 2100 0418 4502 0005 1332', 'ES91-2100-0418-4502-0005-1332', ' IBAN: ES91 2100 0418 4502 0005 1332\n',
  ])('fills every box from %j, in any box', (text) => {
    for (const [groups, index] of [[empty, 0], [empty, 3], [SPANISH.map(() => '9999'), 0]] as const) {
      expect(pasteIban([...groups], index, text)).toEqual({ groups: SPANISH, focus: 5 });
    }
  });

  it('puts the 20 digits after ES91 in the five boxes that follow it', () => {
    const digits = '2100 0418 4502 0005 1332';
    expect(pasteIban(['ES91', ...empty.slice(1)], 1, digits)?.groups).toEqual(SPANISH);
    expect(pasteIban(empty, 0, digits)?.groups).toEqual(['', ...SPANISH.slice(1)]);
  });

  it('runs a shorter text on from its box and keeps what surrounds the selection', () => {
    expect(pasteIban(SPANISH, 2, '77', '0', '8')).toEqual({ groups: ['ES91', '2100', '0778', '4502', '0005', '1332'], focus: 3 });
    expect(pasteIban(empty, 1, '210004')).toEqual({ groups: ['', '2100', '04', '', '', ''], focus: 2 });
  });

  it.each(['ES91 2100 0418 4502 0005 1332 99', 'ES91 2100 0418 4502 0005 13AB', '--', 'DE' + '1'.repeat(33)])(
    'refuses %j rather than dropping characters', (text) => { expect(pasteIban(empty, 0, text)).toBeNull(); });

  it('grows for a longer IBAN of another country', () => {
    const french = 'FR1420041010050500013M02606';
    const pasted = pasteIban(empty, 0, french)!;
    expect(joinIbanGroups(pasted.groups)).toBe(french);
    expect(pasted.groups).toHaveLength(7);
    const longest = 'MT84MALT011000012345MTLCAST001SXYZ';
    expect(joinIbanGroups(pasteIban(empty, 0, longest)!.groups)).toBe(longest);
  });
});

describe('typing in a box', () => {
  it('changes that box only, with digits alone in a Spanish account', () => {
    expect(typeIbanGroup(SPANISH, 2, '04x9')).toEqual(['ES91', '2100', '049', '4502', '0005', '1332']);
    expect(typeIbanGroup(['GB29', ...empty.slice(1)], 1, 'nwbk')[1]).toBe('NWBK');
  });

  it('adds a box for another country once the last one is full', () => {
    const groups = ['FR14', '2004', '1010', '0505', '0001', '3M0'];
    expect(typeIbanGroup(groups, 5, '3M0')).toHaveLength(6);
    expect(typeIbanGroup(groups, 5, '3M02')).toHaveLength(7);
    expect(typeIbanGroup(SPANISH, 5, '1332')).toHaveLength(6);
  });
});
