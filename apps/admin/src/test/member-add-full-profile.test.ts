import { describe, expect, it } from 'vitest';
import {
  MEMBER_ADD_PROFILE_FIELDS,
  MEMBER_EDITABLE_PROFILE_FIELDS,
  emptyMemberEditForm,
  toMemberProfileBody,
} from '@/app/[locale]/members/memberProfile';

// #4026: creating a Member offers and submits what editing one does.
describe('Add Member full profile (#4026)', () => {
  it('offers every editable Profile field after Name, in the Profile order', () => {
    expect(MEMBER_ADD_PROFILE_FIELDS.map((f) => f.key)).toEqual(
      MEMBER_EDITABLE_PROFILE_FIELDS.map((f) => f.key).filter((k) => k !== 'name'),
    );
  });

  it('submits trimmed values and null for blanks', () => {
    expect(toMemberProfileBody({ ...emptyMemberEditForm, name: '  Ana ', address: '  ', date_of_birth: '1990-05-04' }))
      .toEqual({
        name: 'Ana', phone: null, date_of_birth: '1990-05-04', gender: null,
        address: null, emergency_contact: null, notes: null, nif_nie_passport: null,
      });
  });
});
