// #3614: the one rule for a gym's Maintenance status.
import { describe, expect, it } from 'vitest';
import { gymMaintenanceBody, isAllowedDuringMaintenance, parseGymStatusChange } from '../domain/gymMaintenance';

const active = { status: 'active', maintenance_until: null };
const inMaintenance = { status: 'maintenance', maintenance_until: new Date('2026-12-01T10:00:00Z') };

describe('parseGymStatusChange', () => {
  it('requires an end when entering maintenance', () => {
    expect(parseGymStatusChange({ status: 'maintenance' }, active).ok).toBe(false);
    expect(parseGymStatusChange({ status: 'maintenance', maintenance_until: '' }, active).ok).toBe(false);
    expect(parseGymStatusChange({ status: 'maintenance', maintenance_until: 'nonsense' }, active).ok).toBe(false);
    expect(parseGymStatusChange({ status: 'maintenance', maintenance_until: '2026-12-01T10:00' }, active).ok).toBe(false);
    const ok = parseGymStatusChange({ status: 'maintenance', maintenance_until: '2026-12-01T11:00:00+01:00' }, active);
    expect(ok).toEqual({ ok: true, status: 'maintenance', maintenanceUntil: new Date('2026-12-01T10:00:00Z') });
  });

  it('keeps a stored end on an edit that does not mention it', () => {
    expect(parseGymStatusChange({}, inMaintenance)).toEqual({ ok: true, status: undefined, maintenanceUntil: undefined });
    expect(parseGymStatusChange({ maintenance_until: null }, inMaintenance).ok).toBe(false);
  });

  it('clears the end on leaving maintenance and refuses one outside it', () => {
    expect(parseGymStatusChange({ status: 'active' }, inMaintenance)).toEqual({ ok: true, status: 'active', maintenanceUntil: null });
    expect(parseGymStatusChange({ status: 'inactive', maintenance_until: null }, inMaintenance)).toEqual({ ok: true, status: 'inactive', maintenanceUntil: null });
    expect(parseGymStatusChange({ maintenance_until: '2026-12-01T10:00:00Z' }, active).ok).toBe(false);
    expect(parseGymStatusChange({ status: 'active' }, active)).toEqual({ ok: true, status: 'active', maintenanceUntil: undefined });
  });

  it('refuses a status outside the writable set', () => {
    expect(parseGymStatusChange({ status: 'deleted' }, active).ok).toBe(false);
  });
});

describe('isAllowedDuringMaintenance', () => {
  it('lets a superadmin acting as themselves through, and nobody else but a push-token removal', () => {
    expect(isAllowedDuringMaintenance({ isSuperadmin: true, impersonating: false }, 'GET', '/members')).toBe(true);
    expect(isAllowedDuringMaintenance({ isSuperadmin: true, impersonating: true }, 'GET', '/me/profile')).toBe(false);
    expect(isAllowedDuringMaintenance({ isSuperadmin: false, impersonating: false }, 'GET', '/members')).toBe(false);
    expect(isAllowedDuringMaintenance({ isSuperadmin: false, impersonating: false }, 'DELETE', '/me/devices/abc')).toBe(true);
  });
});

describe('gymMaintenanceBody', () => {
  it('reports the end as a UTC instant whichever way the driver returned it', () => {
    const row = { name: 'Gym', time_zone: 'Europe/Madrid', date_format: 'DD/MM/YYYY', time_format: '24h' };
    expect(gymMaintenanceBody({ ...row, maintenance_until: '2026-12-01 10:00:00' }).maintenance_until).toBe('2026-12-01T10:00:00.000Z');
    expect(gymMaintenanceBody({ ...row, maintenance_until: new Date('2026-12-01T10:00:00Z') }).maintenance_until).toBe('2026-12-01T10:00:00.000Z');
    expect(gymMaintenanceBody({ ...row, name: ' ', maintenance_until: null })).toMatchObject({ gym_name: null, maintenance_until: null, code: 'gym_maintenance' });
  });
});
