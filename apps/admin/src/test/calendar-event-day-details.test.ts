import { describe, expect, it } from 'vitest';
import { eventDayDetails } from '../app/[locale]/calendar/eventDayDetails';

// #4608 — the Calendar Day view's thumbnail and its details popover read the
// API's row as it is: the effective image (the event's own over its
// Activity's), the access mode and the effective eligible services are the
// API's decisions; this only says which of them are shown.

const row = (over: Record<string, unknown> = {}) => ({
  effective_image_url: 'https://cdn.test/e.webp',
  effective_image_thumbnail_url: 'https://cdn.test/e-thumbnail.webp',
  min_participants: 2,
  effective_capacity: 12,
  intensity_level: 4,
  center_name: 'North',
  space_name: 'Studio 1',
  trainer_name: 'Jane',
  location_type: 'physical',
  access_mode: 'professional_services',
  eligible_professional_services: [{ id: 1, name: 'Pilates' }, { id: 2, name: 'Yoga' }],
  ...over,
});

describe('eventDayDetails', () => {
  it('reads every fact of the popover from the row', () => {
    expect(eventDayDetails(row(), 'Morning Flow')).toEqual({
      title: 'Morning Flow',
      imageUrl: 'https://cdn.test/e.webp',
      thumbnailUrl: 'https://cdn.test/e-thumbnail.webp',
      minCapacity: 2,
      maxCapacity: 12,
      intensity: 4,
      center: 'North',
      online: false,
      space: 'Studio 1',
      trainer: 'Jane',
      accessMode: 'professional_services',
      eligibleServices: ['Pilates', 'Yoga'],
    });
  });

  it('draws no thumbnail when the row has no effective image', () => {
    const d = eventDayDetails(row({ effective_image_url: null, effective_image_thumbnail_url: null }), 'X');
    expect(d.imageUrl).toBeNull();
    expect(d.thumbnailUrl).toBeNull();
  });

  it('falls back to the master when no thumbnail is stored', () => {
    expect(eventDayDetails(row({ effective_image_thumbnail_url: null }), 'X').thumbnailUrl).toBe('https://cdn.test/e.webp');
  });

  it.each(['public', 'private'])('lists no eligible services for a %s event', (mode) => {
    expect(eventDayDetails(row({ access_mode: mode }), 'X').eligibleServices).toEqual([]);
  });

  it('leaves unset facts empty rather than inventing them', () => {
    const d = eventDayDetails(row({
      min_participants: null, effective_capacity: null, capacity: null, intensity_level: null,
      center_name: '  ', trainer_name: null, access_mode: 'unknown',
    }), 'X');
    expect(d).toMatchObject({ minCapacity: null, maxCapacity: null, intensity: null, center: null, trainer: null, accessMode: null });
  });
});
