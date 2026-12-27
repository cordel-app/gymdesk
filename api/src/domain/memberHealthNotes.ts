/**
 * #4786 — a Member's Health notes: injuries, conditions and limitations, apart from the
 * administrative `notes`. Who receives and writes them is the `membership.health_notes`
 * permission override; this module judges the value and says what the audit log may hold.
 * The column is stored encrypted, through `infra/personal-data.ts` (#4784).
 */
import { PROTECTED_COLUMNS } from './personalDataEncryption';
import { canAccessFeature, type RoleSet } from '../infra/permissions';

export const HEALTH_NOTES_FEATURE = 'membership.health_notes';
/** The limit of the general notes too. */
export const HEALTH_NOTES_MAX_LENGTH = PROTECTED_COLUMNS.member.maxLength.health_notes;

export function canSeeMemberHealthNotes(roles: RoleSet): boolean {
  return canAccessFeature(roles, 'MEMBERS', HEALTH_NOTES_FEATURE);
}

export type ParsedHealthNotes = { ok: true; value: string | null } | { ok: false; error: string };

/** Text or null; blank text is stored as null. */
export function parseHealthNotes(raw: unknown): ParsedHealthNotes {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, error: 'health_notes must be text or null' };
  const value = raw.trim();
  if (value.length > HEALTH_NOTES_MAX_LENGTH) {
    return { ok: false, error: `health_notes must be at most ${HEALTH_NOTES_MAX_LENGTH} characters` };
  }
  return { ok: true, value: value || null };
}

/** What stands in the audit log for the text: that there was one, never what it said. */
export function maskHealthNotes(value: string | null | undefined): string | null {
  return value ? '[hidden]' : null;
}

/** The audit values of an edit: empty when the text did not change, so an entry that names the field means it did. */
export function healthNotesAudit(before: string | null, after: string | null) {
  if ((before ?? null) === (after ?? null)) return { previous: undefined, next: {} };
  return {
    previous: { health_notes: maskHealthNotes(before) },
    next: { health_notes: maskHealthNotes(after) },
  };
}
