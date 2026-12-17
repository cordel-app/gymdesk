import { describe, expect, it } from 'vitest';
import { decideProductSharingType, professionalServiceRequirement, sessionsProductSharingType } from '../domain/productSharingType';

describe('decideProductSharingType (#4493 stage 3)', () => {
  it('a sessions Product is Family whether linked or not, and refuses Individual', () => {
    for (const linkedServiceCount of [0, 1, 2]) {
      expect(decideProductSharingType({ requested: undefined, type: 'sessions', linkedServiceCount })).toEqual({ ok: true, value: 'shared' });
      expect(decideProductSharingType({ requested: 'shared', type: 'sessions', linkedServiceCount })).toEqual({ ok: true, value: 'shared' });
      const refused = decideProductSharingType({ requested: 'individual', type: 'sessions', linkedServiceCount });
      expect(refused.ok === false && refused.code).toBe('sharing_type_follows_service');
    }
  });

  it('any other type keeps the request, and an absent value leaves the column alone', () => {
    expect(decideProductSharingType({ requested: 'individual', type: 'service', linkedServiceCount: 0 })).toEqual({ ok: true, value: 'individual' });
    expect(decideProductSharingType({ requested: 'shared', type: 'fee', linkedServiceCount: 0 })).toEqual({ ok: true, value: 'shared' });
    expect(decideProductSharingType({ requested: undefined, type: 'fee', linkedServiceCount: 0 })).toEqual({ ok: true, value: null });
  });

  it('a One per Member sessions Product stays Individual (#3689)', () => {
    expect(decideProductSharingType({ requested: 'individual', type: 'sessions', linkedServiceCount: 0, onePerMember: true }))
      .toEqual({ ok: true, value: 'individual' });
  });

  it('normalizeProductSharingType: One per Member, then sessions, then the stored value', async () => {
    const { normalizeProductSharingType } = await import('../domain/productSharingType');
    expect(normalizeProductSharingType('shared', { onePerMember: true, type: 'sessions' })).toBe('individual');
    expect(normalizeProductSharingType('individual', { onePerMember: false, type: 'sessions' })).toBe('shared');
    expect(normalizeProductSharingType('individual', { onePerMember: false, type: 'fee' })).toBe('individual');
  });

  it('parseBaseProductInput: a sessions template is Family and refuses Individual', async () => {
    const { parseBaseProductInput } = await import('../domain/baseProducts');
    const created = parseBaseProductInput({ name: 'X', type: 'sessions', units: 5 });
    expect('value' in created && created.value.sharing_type).toBe('shared');
    expect('error' in parseBaseProductInput({ name: 'X', type: 'sessions', units: 5, sharing_type: 'individual' })).toBe(true);
    // A legacy sessions template holding Individual is put right by an unrelated edit.
    const legacy = { ...(created as any).value, sharing_type: 'individual' };
    const edited = parseBaseProductInput({ notes: 'n' }, legacy);
    expect('value' in edited && edited.value.sharing_type).toBe('shared');
  });
});

describe('One per Member forces Individual (#3689)', () => {
  it('normalizes to Individual whatever was asked, and refuses a Professional Service link', () => {
    expect(decideProductSharingType({ requested: 'shared', type: 'service', linkedServiceCount: 0, onePerMember: true }))
      .toEqual({ ok: true, value: 'individual' });
    expect(decideProductSharingType({ requested: undefined, type: 'service', linkedServiceCount: 0, onePerMember: true }))
      .toEqual({ ok: true, value: 'individual' });
    const linked = decideProductSharingType({ requested: undefined, type: 'sessions', linkedServiceCount: 1, onePerMember: true });
    expect(linked.ok).toBe(false);
    expect(linked.ok === false && linked.code).toBe('one_per_member_requires_individual');
    expect(decideProductSharingType({ requested: 'shared', type: 'service', linkedServiceCount: 0, onePerMember: false }))
      .toEqual({ ok: true, value: 'shared' });
  });

  it('parseBaseProductInput normalizes a One per Member template to Individual', async () => {
    const { parseBaseProductInput } = await import('../domain/baseProducts');
    const created = parseBaseProductInput({ name: 'X', one_per_member: true, sharing_type: 'shared' });
    expect('value' in created && created.value.sharing_type).toBe('individual');
    const off = parseBaseProductInput({ name: 'X', one_per_member: false, sharing_type: 'shared' });
    expect('value' in off && off.value.sharing_type).toBe('shared');
    // A legacy template holding both is put right by an unrelated edit.
    const legacy = { ...(off as any).value, one_per_member: true, sharing_type: 'shared' };
    const edited = parseBaseProductInput({ notes: 'n' }, legacy);
    expect('value' in edited && edited.value.sharing_type).toBe('individual');
  });
});

describe('sessionsProductSharingType / professionalServiceRequirement (#4557)', () => {
  it("reads the linked services' one Sharing Type, mixed when they disagree, null with none", () => {
    expect(sessionsProductSharingType([])).toBeNull();
    expect(sessionsProductSharingType([{ sharing_type: 'family' }])).toBe('family');
    expect(sessionsProductSharingType([{ sharing_type: 'individual' }])).toBe('individual');
    expect(sessionsProductSharingType([{ sharing_type: 'individual' }, { sharing_type: 'individual' }])).toBe('individual');
    expect(sessionsProductSharingType([{ sharing_type: 'family' }, { sharing_type: 'individual' }])).toBe('mixed');
    expect(sessionsProductSharingType([{ sharing_type: null }])).toBe('family');
  });

  it('requires a service of a sessions Product only, and never of a One per Member one', () => {
    const refused = professionalServiceRequirement({ type: 'sessions', onePerMember: false, linkedServiceCount: 0 });
    expect(refused.ok === false && refused.code).toBe('professional_service_required');
    expect(professionalServiceRequirement({ type: 'sessions', onePerMember: false, linkedServiceCount: 1 }).ok).toBe(true);
    expect(professionalServiceRequirement({ type: 'sessions', onePerMember: true, linkedServiceCount: 0 }).ok).toBe(true);
    for (const type of ['fee', 'service', 'merchandise', 'other']) {
      expect(professionalServiceRequirement({ type, onePerMember: false, linkedServiceCount: 0 }).ok).toBe(true);
    }
  });
});
