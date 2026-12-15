// #4451 stage 1: the First Name / Last Name rule and its migration copy.
import { describe, expect, it } from 'vitest';
import {
  composeMemberName,
  memberNameColumns,
  parseMemberNameInput,
  splitMemberName,
  storedMemberName,
} from '../domain/memberName';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration = require('../infra/migrations/569_member_first_last_name.js');

const CASES: Array<[unknown, string, string]> = [
  ['Ana', 'Ana', ''],
  ['Ana García', 'Ana', 'García'],
  ['  Ana   María  García López ', 'Ana', 'María García López'],
  ['Ana\tGarcía', 'Ana', 'García'],
  ['', '', ''],
  ['   ', '', ''],
  [null, '', ''],
  [undefined, '', ''],
];

describe('splitMemberName', () => {
  it.each(CASES)('splits %j', (input, first, last) => {
    expect(splitMemberName(input)).toEqual({ first_name: first, last_name: last });
  });

  it('loses no word: composing the split gives the normalised name back', () => {
    expect(composeMemberName(...Object.values(splitMemberName(' Ana  María García ')) as [string, string]))
      .toBe('Ana María García');
  });

  it('agrees with the migration copy of the rule', () => {
    for (const [input, first, last] of CASES) {
      expect(migration.splitName(input)).toEqual({ first, last });
    }
  });
});

describe('composeMemberName', () => {
  it('omits an empty part and extra spaces', () => {
    expect(composeMemberName('Ana', '')).toBe('Ana');
    expect(composeMemberName(' Ana ', ' García  López ')).toBe('Ana García López');
    expect(composeMemberName('', 'García')).toBe('García');
    expect(composeMemberName(null, undefined)).toBe('');
  });
});

describe('parseMemberNameInput', () => {
  it('reads first_name and last_name', () => {
    expect(parseMemberNameInput({ first_name: 'Ana', last_name: 'García' }))
      .toEqual({ kind: 'set', value: { first_name: 'Ana', last_name: 'García' } });
  });

  it('splits a legacy name when neither field is mentioned', () => {
    expect(parseMemberNameInput({ name: 'Ana García López' }))
      .toEqual({ kind: 'set', value: { first_name: 'Ana', last_name: 'García López' } });
  });

  it('prefers the split fields over a legacy name', () => {
    expect(parseMemberNameInput({ name: 'Old Name', first_name: 'Ana', last_name: 'García' }))
      .toEqual({ kind: 'set', value: { first_name: 'Ana', last_name: 'García' } });
  });

  it('keeps the stored half the body does not mention', () => {
    const current = { first_name: 'Ana', last_name: 'García' };
    expect(parseMemberNameInput({ last_name: 'López' }, current))
      .toEqual({ kind: 'set', value: { first_name: 'Ana', last_name: 'López' } });
    expect(parseMemberNameInput({ last_name: null }, current))
      .toEqual({ kind: 'set', value: { first_name: 'Ana', last_name: '' } });
  });

  it('is absent when no name field is mentioned', () => {
    expect(parseMemberNameInput({})).toEqual({ kind: 'absent' });
    expect(parseMemberNameInput({ name: null })).toEqual({ kind: 'absent' });
  });

  it('refuses a missing first name, a non-string and an over-long name', () => {
    expect(parseMemberNameInput({ first_name: '  ', last_name: 'García' }).kind).toBe('error');
    expect(parseMemberNameInput({ name: '   ' }).kind).toBe('error');
    expect(parseMemberNameInput({ first_name: 5 }).kind).toBe('error');
    expect(parseMemberNameInput({ first_name: 'a'.repeat(200), last_name: 'b'.repeat(100) }).kind).toBe('error');
  });
});

describe('memberNameColumns / storedMemberName', () => {
  it('writes the composed name and a NULL empty last name', () => {
    expect(memberNameColumns({ first_name: 'Ana', last_name: '' }))
      .toEqual({ name: 'Ana', first_name: 'Ana', last_name: null });
    expect(memberNameColumns({ first_name: 'Ana', last_name: 'García' }))
      .toEqual({ name: 'Ana García', first_name: 'Ana', last_name: 'García' });
  });

  it('reads a row without the split fields from its legacy name', () => {
    expect(storedMemberName({ name: 'Ana García', first_name: null, last_name: null }))
      .toEqual({ first_name: 'Ana', last_name: 'García' });
    expect(storedMemberName({ name: 'x', first_name: 'Ana', last_name: null }))
      .toEqual({ first_name: 'Ana', last_name: '' });
  });
});
