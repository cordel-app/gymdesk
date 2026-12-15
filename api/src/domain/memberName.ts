/**
 * #4451 stage 1: a Member's name is a First Name and a Last Name, and this module
 * is the one place that decides how they relate to the legacy full name.
 *
 * `members.first_name` / `members.last_name` are the fields; `members.name` stays
 * as the composed full name (`First Last`) so every reader that still shows
 * `name` keeps working, and every writer writes all three from `memberNameColumns()`
 * so the two can never drift. Pure: no SQL, no I/O.
 */

export const MEMBER_NAME_MAX_LENGTH = 255;

export interface MemberName {
  first_name: string;
  last_name: string;
}

/**
 * The migration rule (#4451 §1): the first whitespace-delimited word is the First
 * Name and every remaining word, joined with single spaces, is the Last Name. One
 * word leaves the Last Name empty; a blank or missing value is two empty strings.
 * Nothing is discarded: `composeMemberName(splitMemberName(x))` is `x` with its
 * whitespace normalised.
 */
export function splitMemberName(name: unknown): MemberName {
  if (typeof name !== 'string') return { first_name: '', last_name: '' };
  const words = name.trim().split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return { first_name: '', last_name: '' };
  return { first_name: words[0], last_name: words.slice(1).join(' ') };
}

/** `First Last`, omitting an empty part and never leaving extra spaces. */
export function composeMemberName(first: unknown, last: unknown): string {
  return [first, last]
    .map((part) => (typeof part === 'string' ? part.trim().replace(/\s+/g, ' ') : ''))
    .filter((part) => part.length > 0)
    .join(' ');
}

export type MemberNameInput =
  | { kind: 'absent' }
  | { kind: 'set'; value: MemberName }
  | { kind: 'error'; error: string };

function optionalString(value: unknown, field: string): string | undefined | { error: string } {
  if (value === undefined) return undefined;
  if (value === null) return '';
  if (typeof value !== 'string') return { error: `${field} must be a string` };
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (trimmed.length > MEMBER_NAME_MAX_LENGTH) {
    return { error: `${field} must be at most ${MEMBER_NAME_MAX_LENGTH} characters` };
  }
  return trimmed;
}

/**
 * Judges a request body's name. `first_name` / `last_name` win when either is
 * mentioned; a legacy `name` alone is split by the migration rule, so a client
 * written before #4451 keeps working. A field the body names is set; one it does
 * not mention keeps `current` (a partial write). The result must hold a First Name
 * and the composed name must fit the legacy column.
 */
export function parseMemberNameInput(
  body: Record<string, unknown>,
  current?: MemberName | null,
): MemberNameInput {
  const first = optionalString(body.first_name, 'first_name');
  if (first && typeof first === 'object') return { kind: 'error', error: first.error };
  const last = optionalString(body.last_name, 'last_name');
  if (last && typeof last === 'object') return { kind: 'error', error: last.error };

  let value: MemberName;
  if (first !== undefined || last !== undefined) {
    value = {
      first_name: (first as string | undefined) ?? current?.first_name ?? '',
      last_name: (last as string | undefined) ?? current?.last_name ?? '',
    };
  } else if (body.name !== undefined && body.name !== null) {
    if (typeof body.name !== 'string') return { kind: 'error', error: 'name must be a string' };
    value = splitMemberName(body.name);
  } else {
    return { kind: 'absent' };
  }

  if (value.first_name.length === 0) return { kind: 'error', error: 'first_name is required' };
  if (composeMemberName(value.first_name, value.last_name).length > MEMBER_NAME_MAX_LENGTH) {
    return { kind: 'error', error: `The full name must be at most ${MEMBER_NAME_MAX_LENGTH} characters` };
  }
  return { kind: 'set', value };
}

/**
 * The three columns a writer stores for a name: the two fields (an empty Last
 * Name stored as NULL) and the composed legacy `name`.
 */
export function memberNameColumns(value: MemberName): { name: string; first_name: string; last_name: string | null } {
  const first_name = value.first_name.trim().replace(/\s+/g, ' ');
  const last = value.last_name.trim().replace(/\s+/g, ' ');
  return {
    name: composeMemberName(first_name, last),
    first_name,
    last_name: last.length > 0 ? last : null,
  };
}

/**
 * The stored name of a row, as the two fields. A row written before #4451 (or by
 * a test fixture that names only `name`) holds no `first_name`: it reads as its
 * legacy `name` split by the migration rule, so a partial update never loses it.
 */
export function storedMemberName(row: {
  name?: unknown; first_name?: unknown; last_name?: unknown;
}): MemberName {
  if (typeof row.first_name === 'string' && row.first_name.length > 0) {
    return { first_name: row.first_name, last_name: typeof row.last_name === 'string' ? row.last_name : '' };
  }
  return splitMemberName(row.name);
}
