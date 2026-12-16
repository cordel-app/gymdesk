// #4542 stage 1 — which capacity limits a staff Save is outside of.
import { describe, expect, it } from 'vitest';
import { exceededParticipantLimits, parseParticipantSave } from '../domain/participantSaveLimits';

const subject = (id: number, name: string) => ({ id, name, image_url: null, image_thumbnail_url: null });
const base = {
  adding: 1,
  service: { ...subject(1, 'PT'), maxCapacity: 2 as number | null, minParticipants: 1 as number | null, familyOnly: false, occupied: 0 },
  space: { ...subject(2, 'Room'), capacity: 3 as number | null },
  event: { ...subject(3, 'Event'), capacity: null as number | null },
  eventOccupied: 0,
};

describe('exceededParticipantLimits', () => {
  it('is empty inside every limit', () => {
    expect(exceededParticipantLimits(base)).toEqual([]);
  });

  it('reports `6/2` for six members against a capacity of two', () => {
    const out = exceededParticipantLimits({ ...base, adding: 6, space: null });
    expect(out).toEqual([expect.objectContaining({ kind: 'service', current: 6, capacity: 2, reason: 'above_maximum' })]);
  });

  it('counts the rows already held: the service its own, the Space every row', () => {
    const out = exceededParticipantLimits({
      ...base, adding: 1, service: { ...base.service, occupied: 1 }, eventOccupied: 3,
    });
    expect(out.map((l) => [l.kind, l.current, l.capacity])).toEqual([['space', 4, 3]]);
  });

  it('reports the service and the Space separately when both are exceeded', () => {
    const out = exceededParticipantLimits({ ...base, adding: 4 });
    expect(out.map((l) => l.kind)).toEqual(['service', 'space']);
  });

  it('treats an unset limit as none', () => {
    const out = exceededParticipantLimits({
      ...base, adding: 50, service: { ...base.service, maxCapacity: null }, space: { ...base.space, capacity: 0 },
    });
    expect(out).toEqual([]);
  });

  it('reports a Family Only selection below the service minimum, and only for Family Only', () => {
    const fam = { ...base.service, minParticipants: 3, maxCapacity: 4, familyOnly: true };
    expect(exceededParticipantLimits({ ...base, adding: 2, service: fam, space: null }))
      .toEqual([expect.objectContaining({ kind: 'service', current: 2, minimum: 3, reason: 'below_minimum' })]);
    expect(exceededParticipantLimits({ ...base, adding: 2, service: { ...fam, familyOnly: false }, space: null })).toEqual([]);
  });

  it('reports the event\'s own capacity when it is the tighter limit', () => {
    const out = exceededParticipantLimits({ ...base, adding: 2, service: { ...base.service, maxCapacity: null }, event: { ...base.event, capacity: 1 } });
    expect(out.map((l) => [l.kind, l.current, l.capacity])).toEqual([['event', 2, 1]]);
  });
});

describe('parseParticipantSave', () => {
  it('needs the service before the members', () => {
    expect(parseParticipantSave({ class_session_id: 1, member_ids: [1] }).ok).toBe(false);
  });
  it('refuses an empty, repeated or malformed member list', () => {
    for (const member_ids of [[], [1, 1], [0], ['x'], 'nope']) {
      expect(parseParticipantSave({ class_session_id: 1, professional_service_id: 2, member_ids }).ok).toBe(false);
    }
  });
  it('accepts a confirmation only as a boolean', () => {
    expect(parseParticipantSave({ class_session_id: 1, professional_service_id: 2, member_ids: [3], confirm_over_capacity: 'yes' }).ok).toBe(false);
    expect(parseParticipantSave({ class_session_id: 1, professional_service_id: 2, member_ids: [3], confirm_over_capacity: true }))
      .toEqual({ ok: true, value: { eventId: 1, serviceId: 2, memberIds: [3], confirmOverCapacity: true } });
  });
});
