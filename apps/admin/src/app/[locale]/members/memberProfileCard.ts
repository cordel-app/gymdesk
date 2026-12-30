import type { GymFormatSettings } from '@/lib/gymFormat';
import { formatProfileDate, memberGenderLabelKey, type MemberProfile } from './memberProfile';

/** The filled icon a fact of the member profile modal wears (`MemberProfileModal`). */
export type MemberProfileCardIcon =
  | 'email' | 'phone' | 'birthday' | 'gender' | 'address' | 'emergency' | 'document';

export interface MemberProfileCardItem {
  icon: MemberProfileCardIcon;
  /** Inside the `members` namespace. */
  labelKey: string;
  /** Null reads as the app's dash. */
  value: string | null;
}

export type MemberProfileCardMember = Partial<MemberProfile> & { name: string; email: string };

/**
 * #4856 — the facts under the photo in the modal the Members table's thumbnail
 * opens: how to reach the Member and who they are. A field the API did not give
 * this reader (#4781: the document and the address) is absent from the row and
 * from here; an empty one is kept, with no value. Notes and Health notes are
 * left out: they are read in the Member's card, not on an enlarged photo.
 */
export function memberProfileCardItems(
  member: MemberProfileCardMember,
  { t, gymFormat }: { t: (key: string) => string; gymFormat: GymFormatSettings },
): MemberProfileCardItem[] {
  const text = (value: string | null | undefined) => value?.trim() || null;
  const genderKey = memberGenderLabelKey(member.gender);
  const items: MemberProfileCardItem[] = [
    { icon: 'email', labelKey: 'label_email', value: text(member.email) },
    { icon: 'phone', labelKey: 'label_phone', value: text(member.phone) },
    { icon: 'birthday', labelKey: 'label_date_of_birth', value: formatProfileDate(member.date_of_birth, gymFormat) },
    { icon: 'gender', labelKey: 'label_gender', value: genderKey ? t(genderKey) : text(member.gender) },
  ];
  if (member.address !== undefined) items.push({ icon: 'address', labelKey: 'label_address', value: text(member.address) });
  items.push({ icon: 'emergency', labelKey: 'label_emergency_contact', value: text(member.emergency_contact) });
  if (member.nif_nie_passport !== undefined) {
    items.push({ icon: 'document', labelKey: 'label_document', value: text(member.nif_nie_passport) });
  }
  return items;
}
