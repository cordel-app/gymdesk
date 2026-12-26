import { describe, expect, it } from 'vitest';
import {
  MEMBER_ADD_NAME_FIELDS,
  MEMBER_ADD_PROFILE_FIELDS,
  MEMBER_EDITABLE_PROFILE_FIELDS,
  emptyMemberEditForm,
  toMemberProfileBody,
} from '@/app/[locale]/members/memberProfile';

// #4026: creating a Member offers and submits what editing one does.
describe('Add Member full profile (#4026)', () => {
  it('offers every editable Profile field, First Name and Last Name first, in the Profile order', () => {
    // #4451: the name is two fields, and together the two lists are the whole editable Profile.
    expect(MEMBER_ADD_NAME_FIELDS.map((f) => f.key)).toEqual(['first_name', 'last_name']);
    expect([...MEMBER_ADD_NAME_FIELDS, ...MEMBER_ADD_PROFILE_FIELDS].map((f) => f.key)).toEqual(
      MEMBER_EDITABLE_PROFILE_FIELDS.map((f) => f.key),
    );
  });

  it('submits trimmed values and null for blanks', () => {
    expect(toMemberProfileBody({ ...emptyMemberEditForm, first_name: '  Ana ', last_name: ' ', address: '  ', date_of_birth: '1990-05-04' }))
      .toEqual({
        first_name: 'Ana', last_name: null, phone: null, date_of_birth: '1990-05-04', gender: null,
        address: null, emergency_contact: null, notes: null, health_notes: null, nif_nie_passport: null,
      });
  });

  it('leaves out a field the reader does not receive, so saving never clears it (#4786)', () => {
    const body = toMemberProfileBody({ ...emptyMemberEditForm, first_name: 'Ana', notes: 'Pays in cash' }, ['health_notes']);
    expect(body).not.toHaveProperty('health_notes');
    expect(body).toMatchObject({ first_name: 'Ana', notes: 'Pays in cash', phone: null });
  });
});
