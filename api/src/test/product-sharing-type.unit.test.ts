import { describe, expect, it } from 'vitest';
import { decideProductSharingType } from '../domain/productSharingType';

describe('decideProductSharingType (#2662)', () => {
  it('forces Family while linked and keeps the request otherwise', () => {
    expect(decideProductSharingType({ requested: undefined, linkedServiceCount: 1 })).toEqual({ ok: true, value: 'shared' });
    expect(decideProductSharingType({ requested: 'shared', linkedServiceCount: 2 })).toEqual({ ok: true, value: 'shared' });
    expect(decideProductSharingType({ requested: 'individual', linkedServiceCount: 1 }).ok).toBe(false);
    expect(decideProductSharingType({ requested: 'individual', linkedServiceCount: 0 })).toEqual({ ok: true, value: 'individual' });
    expect(decideProductSharingType({ requested: undefined, linkedServiceCount: 0 })).toEqual({ ok: true, value: null });
  });
});

describe('One per Member forces Individual (#3689)', () => {
  it('normalizes to Individual whatever was asked, and refuses a Professional Service link', () => {
    expect(decideProductSharingType({ requested: 'shared', linkedServiceCount: 0, onePerMember: true }))
      .toEqual({ ok: true, value: 'individual' });
    expect(decideProductSharingType({ requested: undefined, linkedServiceCount: 0, onePerMember: true }))
      .toEqual({ ok: true, value: 'individual' });
    const linked = decideProductSharingType({ requested: undefined, linkedServiceCount: 1, onePerMember: true });
    expect(linked.ok).toBe(false);
    expect(linked.ok === false && linked.code).toBe('one_per_member_requires_individual');
    expect(decideProductSharingType({ requested: 'shared', linkedServiceCount: 0, onePerMember: false }))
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
