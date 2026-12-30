// #1374 — a **Member's profile image**: the key it is stored under, the folder
// markers, the ownership predicate and the upload rules. Pure, so no DB and no
// bucket (`domain/memberImages.ts` is the one place all four are decided).

import { beforeEach, describe, expect, it } from 'vitest';
import {
  MEMBERS_FOLDER,
  MEMBER_IMAGE_INPUT_FORMATS,
  MEMBER_IMAGE_REJECTION_MESSAGES,
  MEMBER_IMAGE_SIZE,
  MEMBER_IMAGE_STORED_MIME,
  MEMBER_IMAGE_THUMBNAIL_SIZE,
  buildMemberImageKey,
  buildMemberImageThumbnailKey,
  isGymOwnedMemberImageUrl,
  isRandomPhotoKey,
  memberImageFolderKeys,
  memberImageMaxBytes,
  memberImageUploadRateLimitMax,
  memberPhotoInitials,
  memberPhotoUuid,
  newMemberPhotoUuid,
  newPhotoToken,
} from '../domain/memberImages';

const PREFIX = 'gyms/gym_abc-Fitness-Club';

describe('member image keys (#1374 §1, #1449, #4782)', () => {
  const UUID = '550e8400-e29b-41d4-a716-446655440000';
  const OSCAR = { id: 18, first_name: 'Oscar', last_name: 'Segarra' };

  it('is <id>-<initials>-<uuid>.webp, and <id>-<initials>-thumbnail-<uuid>.webp', () => {
    expect(MEMBERS_FOLDER).toBe('members');
    expect(buildMemberImageKey(PREFIX, OSCAR, UUID)).toBe(`${PREFIX}/members/18-OsSe-${UUID}.webp`);
    expect(buildMemberImageThumbnailKey(PREFIX, OSCAR, UUID)).toBe(`${PREFIX}/members/18-OsSe-thumbnail-${UUID}.webp`);
  });

  it('abbreviates each part of the name to two letters, never the whole of it', () => {
    const cases: [string | null, string | null, string][] = [
      ['Oscar', 'Segarra', 'OsSe'],
      ['OSCAR', 'segarra vila', 'OsSe'],
      ['Álvaro', 'Ñíguez', 'AlNi'],
      ["D'Arcy", '  de la Cruz', 'DaDe'],
      ['Ada', null, 'Ad'],
      ['Bo', 'Li', 'BL'],
      ['J', 'Smith', 'Sm'],
      ['李', '王', ''],
      [null, '', ''],
    ];
    for (const [first_name, last_name, expected] of cases) {
      expect(memberPhotoInitials({ first_name, last_name }), `${first_name} ${last_name}`).toBe(expected);
    }
  });

  it('leaves the initials out when the name gives none', () => {
    const nameless = { id: 7, first_name: null, last_name: null };
    expect(buildMemberImageKey(PREFIX, nameless, UUID)).toBe(`${PREFIX}/members/7-${UUID}.webp`);
    expect(buildMemberImageThumbnailKey(PREFIX, nameless, UUID)).toBe(`${PREFIX}/members/7-thumbnail-${UUID}.webp`);
  });

  it('makes a different UUID each time', () => {
    expect(new Set(Array.from({ length: 50 }, () => newMemberPhotoUuid())).size).toBe(50);
  });

  it('reads the UUID back from a key of this format only', () => {
    for (const member of [OSCAR, { id: 7, first_name: null, last_name: null }, { id: 8, first_name: 'Bo', last_name: null }]) {
      const uuid = newMemberPhotoUuid();
      expect(memberPhotoUuid(buildMemberImageKey(PREFIX, member, uuid))).toBe(uuid);
      expect(memberPhotoUuid(buildMemberImageThumbnailKey(PREFIX, member, uuid, 'png'))).toBe(uuid);
    }
    for (const name of [
      '42-Maria-Jose-Perez.webp', '42-Maria-thumbnail.webp', '42-member.png', `42-Oscar-Segarra-${UUID}.webp`,
      `42-${newPhotoToken()}.webp`, `42-${newPhotoToken()}-thumbnail.webp`,
    ]) {
      expect(memberPhotoUuid(`${PREFIX}/members/${name}`), name).toBeNull();
    }
  });

  it("tells a Staff photo's random address from one that carries a name", () => {
    expect(newPhotoToken()).toMatch(/^[0-9a-f]{32}$/);
    expect(isRandomPhotoKey(`${PREFIX}/staff/42-${newPhotoToken()}.webp`)).toBe(true);
    expect(isRandomPhotoKey(`${PREFIX}/staff/42-${newPhotoToken()}-thumbnail.png`)).toBe(true);
    for (const name of ['42-Maria-Jose-Perez.webp', '42-Maria-thumbnail.webp', '42-Ada.webp']) {
      expect(isRandomPhotoKey(`${PREFIX}/staff/${name}`), name).toBe(false);
    }
  });

  it('lists the folder markers outermost first', () => {
    expect(memberImageFolderKeys(PREFIX)).toEqual([`${PREFIX}/`, `${PREFIX}/members/`]);
  });
});

describe('ownership (#719 §19, one feature over)', () => {
  beforeEach(() => {
    process.env.CLOUDFLARE_R2_PUBLIC_URL = 'https://cdn.example.com';
  });

  const url = (key: string) => `https://cdn.example.com/${key}`;

  it('answers false for nothing, for a URL that is not ours and for a bare key', () => {
    expect(isGymOwnedMemberImageUrl(null, PREFIX)).toBe(false);
    expect(isGymOwnedMemberImageUrl('https://example.org/photo.png', PREFIX)).toBe(false);
    expect(isGymOwnedMemberImageUrl(url(`${PREFIX}/members/1-a.png`), null)).toBe(false);
    expect(isGymOwnedMemberImageUrl(`${PREFIX}/members/1-a.png`, PREFIX)).toBe(false);
  });

  it("is true only under this gym's members/ branch", () => {
    expect(isGymOwnedMemberImageUrl(url(`${PREFIX}/members/1-Ana.png`), PREFIX)).toBe(true);
    // Another gym whose prefix starts the same way.
    expect(isGymOwnedMemberImageUrl(url(`${PREFIX}Plus/members/1-Ana.png`), PREFIX)).toBe(false);
    // The gym's own object of another feature is not this one's to delete.
    expect(isGymOwnedMemberImageUrl(url(`${PREFIX}/goals/1-Weight.png`), PREFIX)).toBe(false);
    // The platform's.
    expect(isGymOwnedMemberImageUrl(url('cordel/goals/1-Weight.png'), PREFIX)).toBe(false);
  });
});

describe('upload rules (#1449)', () => {
  it('stores 1080 and 256, both WebP, and accepts four input formats', () => {
    expect(MEMBER_IMAGE_SIZE).toBe(1080);
    expect(MEMBER_IMAGE_THUMBNAIL_SIZE).toBe(256);
    expect(MEMBER_IMAGE_STORED_MIME).toBe('image/webp');
    expect([...MEMBER_IMAGE_INPUT_FORMATS]).toEqual(['jpeg', 'png', 'webp', 'gif']);
  });

  it('bounds the upload by MEMBER_IMAGE_MAX_MB: default 10, clamped at 25', () => {
    expect(memberImageMaxBytes({})).toBe(10 * 1024 * 1024);
    expect(memberImageMaxBytes({ MEMBER_IMAGE_MAX_MB: '5' })).toBe(5 * 1024 * 1024);
    expect(memberImageMaxBytes({ MEMBER_IMAGE_MAX_MB: '500' })).toBe(25 * 1024 * 1024);
    expect(memberImageMaxBytes({ MEMBER_IMAGE_MAX_MB: 'abc' })).toBe(10 * 1024 * 1024);
    expect(memberImageMaxBytes({ MEMBER_IMAGE_MAX_MB: '-3' })).toBe(10 * 1024 * 1024);
  });

  it('limits uploads per person: default 30 per window, MEMBER_IMAGE_UPLOAD_RATE_LIMIT_MAX overrides', () => {
    expect(memberImageUploadRateLimitMax({})).toBe(30);
    expect(memberImageUploadRateLimitMax({ MEMBER_IMAGE_UPLOAD_RATE_LIMIT_MAX: '5' })).toBe(5);
    expect(memberImageUploadRateLimitMax({ MEMBER_IMAGE_UPLOAD_RATE_LIMIT_MAX: 'x' })).toBe(30);
  });

  it('has a message for every rejection', () => {
    for (const reason of ['unreadable', 'unsupported_format', 'too_many_pixels'] as const) {
      expect(MEMBER_IMAGE_REJECTION_MESSAGES[reason]).toBeTruthy();
    }
  });
});
