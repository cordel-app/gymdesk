import { describe, expect, it } from 'vitest';
import {
  activityEventSlices, averageLabel, centerEventSlices, selectedCenter, type CenterSummary,
} from '@/app/[locale]/organization/organizationDashboardView';

const center = (id: number, events: number, avg: number | null, activities: CenterSummary['activities'] = []): CenterSummary => ({
  id, name: `C${id}`, members: 0, staff: 0, events, attendees: 0, avg_attendees: avg, activities,
});
const line = (e: string, a: string) => `${e}|${a}`;

describe('organization dashboard view (#4219)', () => {
  it('reads a missing average as a dash, never 0', () => {
    expect(averageLabel(null, undefined as any)).toBe('—');
    expect(averageLabel(2.5, undefined as any)).toMatch(/^2[.,]5$/);
  });

  it('draws a slice only for a center that held events', () => {
    const slices = centerEventSlices([center(1, 3, 2), center(2, 0, null)], undefined as any, line);
    expect(slices).toEqual([{ id: 'center-1', name: 'C1', value: 3, valueLabel: '3|2' }]);
  });

  it('names custom events with no Activity', () => {
    const slices = activityEventSlices(
      center(1, 2, 1, [{ activity_type_id: null, name: null, events: 2, attendees: 2, avg_attendees: 1 }]),
      undefined as any, 'Other', line,
    );
    expect(slices[0]).toMatchObject({ id: 'activity-other', name: 'Other', value: 2 });
  });

  it('keeps the chosen center, else falls back to the first', () => {
    const cs = [center(1, 0, null), center(2, 0, null)];
    expect(selectedCenter(cs, 2)?.id).toBe(2);
    expect(selectedCenter(cs, 9)?.id).toBe(1);
    expect(selectedCenter([], null)).toBeNull();
  });
});
