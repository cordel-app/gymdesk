// #3562 — the pure half of Send Mass Communication.
import { describe, expect, it } from 'vitest';
import { memberInScopes, parseMassCommunicationScopes, parseSendKey } from '../domain/massCommunication';

const access = (o: { all?: boolean; ids?: number[]; online?: boolean }) =>
  ({ all: o.all ?? false, centerIds: new Set(o.ids ?? []), online: o.online ?? false });

describe('parseMassCommunicationScopes', () => {
  it('requires at least one scope and valid types', () => {
    expect(parseMassCommunicationScopes(undefined).ok).toBe(false);
    expect(parseMassCommunicationScopes({}).ok).toBe(false);
    expect(parseMassCommunicationScopes({ online: 'yes' }).ok).toBe(false);
    expect(parseMassCommunicationScopes({ center_ids: [0] }).ok).toBe(false);
    expect(parseMassCommunicationScopes({ center_ids: 'x' }).ok).toBe(false);
  });
  it('deduplicates and sorts center ids', () => {
    const r = parseMassCommunicationScopes({ center_ids: [3, '1', 3] });
    expect(r).toEqual({ ok: true, scopes: { all_members: false, all_centers: false, online: false, center_ids: [1, 3] } });
  });
  it('#3619: refuses overlapping scopes, allows online with either center choice', () => {
    expect(parseMassCommunicationScopes({ all_members: true, online: true }).ok).toBe(false);
    expect(parseMassCommunicationScopes({ all_members: true, all_centers: true }).ok).toBe(false);
    expect(parseMassCommunicationScopes({ all_members: true, center_ids: [1] }).ok).toBe(false);
    expect(parseMassCommunicationScopes({ all_centers: true, center_ids: [1] }).ok).toBe(false);
    expect(parseMassCommunicationScopes({ all_centers: true, online: true }).ok).toBe(true);
    expect(parseMassCommunicationScopes({ center_ids: [1], online: true }).ok).toBe(true);
    expect(parseMassCommunicationScopes({ all_members: true, online: false, center_ids: [] }).ok).toBe(true);
  });
});

describe('memberInScopes', () => {
  const active = [1, 2];
  it('all members reaches a member with no plan', () => {
    expect(memberInScopes({ all_members: true, all_centers: false, online: false, center_ids: [] }, null, active)).toBe(true);
  });
  it('a member with no plan has no center or online access', () => {
    expect(memberInScopes({ all_members: false, all_centers: true, online: true, center_ids: [1] }, null, active)).toBe(false);
  });
  it('all centres needs an active physical center; online alone does not count', () => {
    const s = { all_members: false, all_centers: true, online: false, center_ids: [] };
    expect(memberInScopes(s, access({ ids: [2] }), active)).toBe(true);
    expect(memberInScopes(s, access({ all: true }), active)).toBe(true);
    expect(memberInScopes(s, access({ online: true }), active)).toBe(false);
    expect(memberInScopes(s, access({ ids: [9] }), active)).toBe(false);
  });
  it('individual centres and online combine as a union', () => {
    const s = { all_members: false, all_centers: false, online: true, center_ids: [1] };
    expect(memberInScopes(s, access({ ids: [1] }), active)).toBe(true);
    expect(memberInScopes(s, access({ online: true }), active)).toBe(true);
    expect(memberInScopes(s, access({ ids: [2] }), active)).toBe(false);
  });
});

describe('parseSendKey', () => {
  it('accepts 8-64 URL-safe characters only', () => {
    expect(parseSendKey('abcdefgh')).toBe('abcdefgh');
    expect(parseSendKey('short')).toBeNull();
    expect(parseSendKey('bad key!!')).toBeNull();
    expect(parseSendKey(42)).toBeNull();
  });
});
