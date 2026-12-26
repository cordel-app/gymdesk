// #4783 — the periods, and how an audit entry loses one person's values without
// touching another's. What the job and the Recycle Bin do is personal-data-retention.test.ts.
import { describe, expect, it } from 'vitest';
import {
  ANONYMIZED, redactAuditRow, restorableUntil, retentionConfig, type AuditPerson, type AuditRow,
} from '../domain/personalDataRetention';

describe('retentionConfig()', () => {
  it('is off, 90 days and 5 years unless the environment says otherwise', () => {
    expect(retentionConfig({})).toEqual({ enabled: false, eraseAfterDays: 90, anonymizeAfterYears: 5 });
    expect(retentionConfig({
      PERSONAL_DATA_RETENTION_ENABLED: 'true', PERSONAL_DATA_ERASE_AFTER_DAYS: '30', PERSONAL_DATA_ANONYMIZE_AFTER_YEARS: '6',
    })).toEqual({ enabled: true, eraseAfterDays: 30, anonymizeAfterYears: 6 });
  });

  it('never turns on, nor shortens a period, from a value it cannot read', () => {
    for (const bad of ['', '1', 'yes', 'TRUE', ' true']) {
      expect(retentionConfig({ PERSONAL_DATA_RETENTION_ENABLED: bad }).enabled).toBe(false);
    }
    for (const bad of ['', '0', '-5', '90d', 'NaN']) {
      expect(retentionConfig({ PERSONAL_DATA_ERASE_AFTER_DAYS: bad }).eraseAfterDays).toBe(90);
    }
  });
});

describe('restorableUntil()', () => {
  const on = { enabled: true, eraseAfterDays: 90, anonymizeAfterYears: 5 };
  it('is the deletion plus the first period, and nothing while the job is off or once erased', () => {
    expect(restorableUntil('2026-01-01T10:00:00Z', null, on)).toBe('2026-04-01T10:00:00.000Z');
    expect(restorableUntil('2026-01-01T10:00:00Z', null, { ...on, enabled: false })).toBeNull();
    expect(restorableUntil('2026-01-01T10:00:00Z', '2026-02-01T10:00:00Z', on)).toBeNull();
  });
});

describe('redactAuditRow()', () => {
  const ana: AuditPerson = {
    kind: 'member', id: 7, names: ['Ana López', 'Ana Ruiz'], uniqueNames: ['Ana López'],
    contacts: ['ana@example.com', 'old@example.com'], uniqueContacts: ['old@example.com'], healthEntities: new Set(['member_personal_goal:3']),
  };
  const row = (over: Partial<AuditRow>): AuditRow => ({
    id: 1, entity_type: 'center', entity_id: '1', entity_name: 'Main', actor_name: 'Pedro', ip: '1.1.1.1',
    user_agent: 'x', previous_values: null, new_values: null, ...over,
  });

  it('empties every personal key of the person\'s own entry and keeps the rest', () => {
    const change = redactAuditRow(row({
      entity_type: 'member', entity_id: '7', entity_name: 'Ana Ruiz',
      new_values: { id: 7, name: 'Ana Ruiz', phone: '600', notes: 'asthma', gender: null, access_rights: 'granted' },
    }), ana);
    expect(change).toEqual({
      entity_name: ANONYMIZED,
      new_values: { id: 7, name: ANONYMIZED, phone: ANONYMIZED, notes: ANONYMIZED, gender: null, access_rights: 'granted' },
    });
  });

  it('removes the name from an entry about something of theirs', () => {
    expect(redactAuditRow(row({
      entity_type: 'user_membership', entity_id: '9', entity_name: 'Ana López — Basic',
      new_values: { member: { id: 7, name: 'Ana Ruiz' }, plan: 'Basic' },
    }), ana)).toEqual({
      entity_name: `${ANONYMIZED} — Basic`, new_values: { member: { id: 7, name: ANONYMIZED }, plan: 'Basic' },
    });
  });

  it('keeps a name somebody else also has where nothing points at this person', () => {
    expect(redactAuditRow(row({ entity_type: 'member', entity_id: '8', entity_name: 'Ana Ruiz', new_values: { name: 'Ana Ruiz' } }), ana)).toBeNull();
    expect(redactAuditRow(row({ entity_type: 'user_membership', entity_name: 'Ana Ruiz — Basic', new_values: { member: { id: 70, name: 'Ana Ruiz' } } }), ana)).toBeNull();
  });

  it('does not match a longer name that starts the same way', () => {
    expect(redactAuditRow(row({ entity_name: 'Ana López García' }), ana)).toBeNull();
  });

  it('drops the whole content of a health record\'s entry', () => {
    expect(redactAuditRow(row({
      entity_type: 'member_personal_goal', entity_id: '3', entity_name: 'Ana López — Lose weight', new_values: { target_value: 60 },
    }), ana)).toEqual({ entity_name: `${ANONYMIZED} — Lose weight`, new_values: { anonymized: true } });
  });

  it('anonymizes what the person did themselves, and keeps the superadmin who acted as them', () => {
    expect(redactAuditRow(row({ actor_name: 'Ana López' }), ana)).toEqual({ actor_name: ANONYMIZED, ip: null, user_agent: null });
    expect(redactAuditRow(row({ actor_name: 'Oscar (impersonating Ana López)' }), ana))
      .toEqual({ actor_name: `Oscar (impersonating ${ANONYMIZED})` });
  });
});
