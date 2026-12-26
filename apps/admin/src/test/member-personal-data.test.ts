import { describe, expect, it } from 'vitest';
import {
  PERSONAL_DATA_FIELD_KEYS,
  invitationShowsPersonalData,
  isPersonalDataField,
  personalDataNeedsNotice,
} from '@/app/[locale]/members/memberPersonalData';

// #4788 — staff are asked for a Member's name and email first; the personal data
// waits for the Member to sign in, or for staff to accept a notice.
describe('Member personal data (#4788)', () => {
  it('is every Profile field staff fill in but the name', () => {
    expect([...PERSONAL_DATA_FIELD_KEYS].sort()).toEqual([
      'address', 'date_of_birth', 'emergency_contact', 'gender', 'health_notes', 'nif_nie_passport', 'notes', 'phone',
    ]);
    expect(isPersonalDataField('first_name')).toBe(false);
    expect(isPersonalDataField('last_name')).toBe(false);
  });

  it('needs the notice until the Member has signed in, invited or not', () => {
    expect(personalDataNeedsNotice({ clerk_user_id: null })).toBe(true);
    expect(personalDataNeedsNotice({})).toBe(true);
    expect(personalDataNeedsNotice({ clerk_user_id: 'user_1' })).toBe(false);
  });

  it('the invitation warns only when its recipient would see personal data', () => {
    const empty = { name: 'Ana', first_name: 'Ana', phone: null, address: ' ', image_url: null };
    expect(invitationShowsPersonalData(empty)).toBe(false);
    expect(invitationShowsPersonalData({ ...empty, phone: '600' })).toBe(true);
    expect(invitationShowsPersonalData({ ...empty, image_url: 'https://x/y.png' })).toBe(true);
    // The Members App never receives the staff's notes (#4781).
    expect(invitationShowsPersonalData({ ...empty, notes: 'Pays in cash' })).toBe(false);
    expect(invitationShowsPersonalData({ ...empty, health_notes: 'Asthma' })).toBe(false);
  });
});
