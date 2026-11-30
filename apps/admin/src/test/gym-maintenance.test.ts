// #3614: the Admin App's reading of a gym in Maintenance.
import { describe, expect, it } from 'vitest';
import {
  blockingMaintenance,
  fromDateTimeLocalValue,
  isGymMaintenanceResponse,
  maintenanceFormatSettings,
  toDateTimeLocalValue,
} from '@/lib/gymMaintenance';

const gym = { name: 'North Gym', status: 'maintenance', maintenance_until: '2026-12-01T10:30:00.000Z' };

describe('blockingMaintenance', () => {
  it('blocks staff and an impersonating superadmin, never a superadmin acting as themselves', () => {
    expect(blockingMaintenance(gym, { isSuperadmin: false, impersonating: false })).toEqual({ gymName: 'North Gym', until: gym.maintenance_until });
    expect(blockingMaintenance(gym, { isSuperadmin: true, impersonating: true })).not.toBeNull();
    expect(blockingMaintenance(gym, { isSuperadmin: true, impersonating: false })).toBeNull();
  });

  it('does not block a gym in any other status, or no gym', () => {
    expect(blockingMaintenance({ ...gym, status: 'active' }, { isSuperadmin: false, impersonating: false })).toBeNull();
    expect(blockingMaintenance(null, { isSuperadmin: false, impersonating: false })).toBeNull();
  });

  it('stays blocking after the expected end has passed', () => {
    expect(blockingMaintenance({ ...gym, maintenance_until: '2000-01-01T00:00:00.000Z' }, { isSuperadmin: false, impersonating: false })).not.toBeNull();
  });
});

describe('the datetime-local field', () => {
  it('round-trips an instant through the browser zone', () => {
    expect(fromDateTimeLocalValue(toDateTimeLocalValue(gym.maintenance_until))).toBe(gym.maintenance_until);
    expect(toDateTimeLocalValue(null)).toBe('');
    expect(fromDateTimeLocalValue('')).toBeNull();
  });
});

describe('isGymMaintenanceResponse', () => {
  it('recognises only the 503 maintenance answer', () => {
    expect(isGymMaintenanceResponse(503, { code: 'gym_maintenance' })).toBe(true);
    expect(isGymMaintenanceResponse(503, { code: 'other' })).toBe(false);
    expect(isGymMaintenanceResponse(403, { code: 'gym_maintenance' })).toBe(false);
  });
});

describe('maintenanceFormatSettings', () => {
  it('takes the gym own settings over the defaults', () => {
    const d = { time_zone: 'Europe/Madrid', date_format: 'DD/MM/YYYY', time_format: '24h', currency: 'EUR' };
    expect(maintenanceFormatSettings(d, { time_zone: 'UTC', time_format: '12h' })).toEqual({ ...d, time_zone: 'UTC', time_format: '12h' });
    expect(maintenanceFormatSettings(d, null)).toEqual(d);
  });
});
