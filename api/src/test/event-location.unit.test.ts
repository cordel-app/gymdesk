// #3742 — the one rule for where an Activity or Calendar Event is held.
import { describe, expect, it } from 'vitest';
import { decideEventLocation, parseEventLocationTypeInput, toEventLocationType } from '../domain/eventLocation';

const decide = (o: Partial<Parameters<typeof decideEventLocation>[0]>) =>
  decideEventLocation({ submitted: undefined, current: null, spaceSubmitted: false, spaceValue: undefined, ...o });

describe('decideEventLocation', () => {
  it('keeps what is stored when nothing is sent, and defaults to physical', () => {
    expect(decide({})).toEqual({ locationType: 'physical', clearSpace: false, clearCenter: false });
    expect(decide({ current: 'online' })).toEqual({ locationType: 'online', clearSpace: true, clearCenter: true });
  });

  it('takes the fallback (the Activity) on create when nothing is sent', () => {
    expect(decide({ fallback: 'online' })).toEqual({ locationType: 'online', clearSpace: true, clearCenter: true });
    expect(decide({ submitted: 'physical', fallback: 'online' })).toEqual({ locationType: 'physical', clearSpace: false, clearCenter: false });
  });

  it('refuses a Space beside Online and an unknown value', () => {
    expect(decide({ submitted: 'online', spaceSubmitted: true, spaceValue: 4 })).toHaveProperty('error');
    expect(decide({ current: 'online', spaceSubmitted: true, spaceValue: '4' })).toHaveProperty('error');
    expect(decide({ submitted: 'online', spaceSubmitted: true, spaceValue: null })).toEqual({ locationType: 'online', clearSpace: true, clearCenter: true });
    expect(decide({ submitted: 'hybrid' })).toHaveProperty('error');
    expect(parseEventLocationTypeInput(null)).toHaveProperty('error');
  });

  it('stage 2: refuses a Center beside Online and clears it otherwise', () => {
    expect(decide({ submitted: 'online', centerSubmitted: true, centerValue: 3 })).toHaveProperty('error');
    expect(decide({ current: 'online', centerSubmitted: true, centerValue: '3' })).toHaveProperty('error');
    expect(decide({ submitted: 'online', centerSubmitted: true, centerValue: '' }))
      .toEqual({ locationType: 'online', clearSpace: true, clearCenter: true });
    expect(decide({ submitted: 'physical', centerSubmitted: true, centerValue: 3 }))
      .toEqual({ locationType: 'physical', clearSpace: false, clearCenter: false });
  });

  it('reads an unknown stored value as physical', () => {
    expect(toEventLocationType('x')).toBe('physical');
    expect(toEventLocationType(null)).toBe('physical');
  });
});

// The column has a DEFAULT, so an INSERT that leaves it out would quietly make
// an Online copy physical. Every production writer names it.
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === 'test' || f === 'migrations' ? [] : sources(p);
    return p.endsWith('.ts') ? [p] : [];
  });
}

describe('every INSERT of an activity or event names location_type', () => {
  it('holds for each production writer', () => {
    const offenders: string[] = [];
    for (const file of sources(join(__dirname, '..'))) {
      const src = readFileSync(file, 'utf8');
      const re = /INSERT INTO (activity_types|calendar_events)\b[^`]*/g;
      for (const m of src.matchAll(re)) {
        if (!/location_type/.test(m[0])) offenders.push(`${file}: ${m[0].slice(0, 60)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
