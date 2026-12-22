// #4710: the fields a Member form marks with `*` are the ones validation enforces.
import { describe, expect, it } from 'vitest';
import { MEMBER_PROFILE_REQUIRED_FIELDS, parseMemberProfileCompletion, STAFF_MEMBER_REQUIRED_FIELDS } from '../domain/memberProfileCompletion';
import { emptyRequiredProfileFields, PROFILE_REQUIRED_FIELDS } from '../../../apps/member/src/lib/profileCompletion';
import { isMemberFieldRequired, MEMBER_REQUIRED_FIELDS, missingMemberFields, requiredLabel } from '../../../apps/admin/src/lib/memberRequiredFields';

describe('Members App completion form', () => {
  it('requires exactly what the API requires', () => {
    // The stored profile's rule (Email included) and the submitted body's (First Name included).
    expect(PROFILE_REQUIRED_FIELDS.filter((f) => f !== 'first_name')).toEqual([...MEMBER_PROFILE_REQUIRED_FIELDS]);
    const refused = parseMemberProfileCompletion({});
    expect(refused).toMatchObject({ ok: false, code: 'missing', fields: PROFILE_REQUIRED_FIELDS.filter((f) => f !== 'email') });
  });

  it('refuses only the empty required fields before sending', () => {
    const values = { first_name: 'Ana', last_name: '', phone: ' ', nif_nie_passport: 'X', gender: 'Woman', emergency_contact: '' };
    expect(emptyRequiredProfileFields(values)).toEqual(['phone']);
  });
});

describe('Admin Member forms', () => {
  it('require exactly what the API requires', () => {
    expect(MEMBER_REQUIRED_FIELDS).toEqual(STAFF_MEMBER_REQUIRED_FIELDS);
  });

  it('marks a label only when its field is required', () => {
    expect(requiredLabel('First Name', isMemberFieldRequired('first_name'))).toBe('First Name *');
    expect(requiredLabel('Emergency contact', isMemberFieldRequired('emergency_contact'))).toBe('Emergency contact');
  });

  it('checks the Email only in a form that holds one', () => {
    expect(missingMemberFields({ first_name: ' ', email: '', emergency_contact: '' })).toEqual(['first_name', 'email']);
    expect(missingMemberFields({ first_name: 'Ana', emergency_contact: '' })).toEqual([]);
  });
});
