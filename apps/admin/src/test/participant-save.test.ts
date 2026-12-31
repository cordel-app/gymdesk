import { describe, expect, it } from 'vitest';
import {
  classifyParticipantSaveRefusal, familyCandidates, holdsAvailableUnit, limitCountLabel, limitImages,
  offeredServices, orderedFamilySelection, participantFlowFor, participantSaveBody, serviceInUse,
} from '@/lib/participantSave';

// #4542 stage 2 — the Admin's reading of the one-Save Professional Services flow.

describe('participantFlowFor', () => {
  it('takes the Family flow only for a Family Only service; an individual (open_group) one takes the Open flow', () => {
    expect(participantFlowFor('family_only')).toBe('family');
    expect(participantFlowFor('open_group')).toBe('open');
    expect(participantFlowFor(null)).toBe('open');
  });
});

describe('offeredServices', () => {
  it('lists the event’s own services with the catalogue’s Booking Type, falling back to the eligible list', () => {
    const catalogue = [{ id: 1, booking_type: 'family_only' }, { id: 2, booking_type: 'open_group' }];
    expect(offeredServices({ services: [{ id: 1, name: 'Duo' }, { id: 1, name: 'Duo' }] }, catalogue))
      .toEqual([{ id: 1, name: 'Duo', booking_type: 'family_only' }]);
    expect(offeredServices({ services: [], eligible_professional_services: [{ id: 2, name: 'PT' }, { id: 9, name: 'X' }] }, catalogue))
      .toEqual([{ id: 2, name: 'PT', booking_type: 'open_group' }, { id: 9, name: 'X', booking_type: null }]);
    expect(offeredServices({}, catalogue)).toEqual([]);
  });
});

describe('serviceInUse', () => {
  const services = [{ id: 1, name: 'Duo', booking_type: 'family_only' }, { id: 2, name: 'PT', booking_type: 'open_group' }];
  it('is the service the bookings name, a guest’s included, and nothing once they have left', () => {
    expect(serviceInUse(services, [{ professional_service_id: 2 }, { professional_service_id: null }, { professional_service_id: 2 }])).toBe(services[1]);
    expect(serviceInUse(services, [])).toBeNull();
  });
  it('leaves the choice to staff when the bookings name several services or one no longer offered', () => {
    expect(serviceInUse(services, [{ professional_service_id: 1 }, { professional_service_id: 2 }])).toBeNull();
    expect(serviceInUse(services, [{ professional_service_id: 9 }])).toBeNull();
  });
});

describe('participantSaveBody', () => {
  it('sends confirm_over_capacity only on the capacity modal’s Save', () => {
    expect(participantSaveBody({ sessionId: 5, serviceId: 7, memberIds: [41, 42] }))
      .toEqual({ class_session_id: 5, professional_service_id: 7, member_ids: [41, 42] });
    expect(participantSaveBody({ sessionId: 5, serviceId: 7, memberIds: [41], confirmOverCapacity: true }).confirm_over_capacity).toBe(true);
  });
});

describe('limitCountLabel', () => {
  it('reads current/capacity, e.g. 6/2', () => {
    expect(limitCountLabel({ current: 6, capacity: 2, minimum: null, reason: 'above_maximum' })).toBe('6/2');
  });
  it('shows the missed minimum when a Family Only service has no maximum', () => {
    expect(limitCountLabel({ current: 1, capacity: null, minimum: 2, reason: 'below_minimum' })).toBe('1/2');
    expect(limitCountLabel({ current: 1, capacity: 4, minimum: 2, reason: 'below_minimum' })).toBe('1/4');
  });
});

describe('limitImages', () => {
  it('shows the thumbnail and opens the full image, each standing in for the other', () => {
    expect(limitImages({ image_url: 'f', image_thumbnail_url: 't' })).toEqual({ thumb: 't', full: 'f' });
    expect(limitImages({ image_url: 'f', image_thumbnail_url: null })).toEqual({ thumb: 'f', full: 'f' });
    expect(limitImages({ image_url: null, image_thumbnail_url: null })).toEqual({ thumb: null, full: null });
  });
});

describe('classifyParticipantSaveRefusal', () => {
  it('reads capacity_exceeded as one entry per exceeded limit', () => {
    const err = { message: 'x', body: { code: 'capacity_exceeded', limits: [
      { kind: 'service', id: 7, name: 'Duo', image_url: null, image_thumbnail_url: 't', current: 6, capacity: 2, minimum: null, reason: 'above_maximum' },
      { kind: 'space', id: 3, name: 'Room', current: 6, capacity: 4 },
      { kind: 'bogus', id: 1, current: 1 },
    ] } };
    const r = classifyParticipantSaveRefusal(err);
    expect(r.kind).toBe('capacity');
    if (r.kind !== 'capacity') return;
    expect(r.limits.map((l) => [l.kind, l.name, limitCountLabel(l)])).toEqual([['service', 'Duo', '6/2'], ['space', 'Room', '6/4']]);
  });

  it('names the member who stopped the save', () => {
    const r = classifyParticipantSaveRefusal({ message: 'No sessions', body: { code: 'no_available_balance', member_ids: [42], member_name: 'Ana' } });
    expect(r).toEqual({ kind: 'member', code: 'no_available_balance', memberIds: [42], memberName: 'Ana', message: 'No sessions' });
  });

  it('falls back to a plain error', () => {
    expect(classifyParticipantSaveRefusal({ message: 'boom', body: { code: 'service_unavailable' } }))
      .toEqual({ kind: 'error', code: 'service_unavailable', message: 'boom' });
    expect(classifyParticipantSaveRefusal({ body: { code: 'capacity_exceeded', limits: [] } }).kind).toBe('error');
  });
});

describe('family selection', () => {
  const family = { members: [
    { member_id: 1, name: 'Owner' }, { member_id: 2, name: 'Kid' }, { member_id: 3, name: 'Booked' },
  ] };

  it('lists the whole family, marking members already on the event', () => {
    const list = familyCandidates({ id: 2, name: 'Kid' }, family, [3]);
    expect(list.map((c) => [c.member_id, c.already_booked])).toEqual([[1, false], [2, false], [3, true]]);
  });

  it('lists only the searched member when they belong to no family', () => {
    expect(familyCandidates({ id: 9, name: 'Solo' }, null, []).map((c) => c.member_id)).toEqual([9]);
  });

  it('sends the searched member first (the initiator), then the family’s order', () => {
    const list = familyCandidates({ id: 2, name: 'Kid' }, family, []);
    expect(orderedFamilySelection(new Set([1, 2, 3]), 2, list)).toEqual([2, 1, 3]);
    expect(orderedFamilySelection(new Set([3, 1]), 2, list)).toEqual([1, 3]);
  });
});

describe('holdsAvailableUnit', () => {
  it('is true only with a unit left on the selected service', () => {
    const wallet = [{ professional_service_id: 7, available_items: 1 }, { professional_service_id: 8, available_items: 0 }];
    expect(holdsAvailableUnit(wallet, 7)).toBe(true);
    expect(holdsAvailableUnit(wallet, 8)).toBe(false);
    expect(holdsAvailableUnit(wallet, 9)).toBe(false);
    expect(holdsAvailableUnit(null, 7)).toBe(false);
  });
});
