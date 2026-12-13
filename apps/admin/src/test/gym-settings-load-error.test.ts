// #4345 — Gym Settings showed a stale "Unauthorized" after a successful load: the
// load effect ran once before the gym was ready (401), re-ran and loaded, and
// nothing cleared the first run's error. The effect must clear the error, wait for
// an active gym and drop a superseded run's answer.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const page = readFileSync(resolve(__dirname, '../app/[locale]/gym-settings/page.tsx'), 'utf8');
const effect = page.slice(page.indexOf('useEffect(() => {'), page.indexOf('}, [apiFetch, activeGym?.id]);'));

describe('#4345 Gym Settings load effect', () => {
  it('clears the previous error before loading', () => {
    expect(effect.indexOf('setError(null)')).toBeGreaterThan(-1);
    expect(effect.indexOf('setError(null)')).toBeLessThan(effect.indexOf("apiFetch('/system/gym-settings')"));
  });

  it('does not request before there is an active gym', () => {
    expect(effect).toMatch(/if \(!activeGym\?\.id\) return;/);
    expect(effect.indexOf('if (!activeGym?.id) return;')).toBeLessThan(effect.indexOf("apiFetch('/system/gym-settings')"));
  });

  it('ignores the answer of a superseded run, success or failure', () => {
    expect(effect).toContain('return () => { cancelled = true; };');
    expect(effect.match(/if \(cancelled\) return;/g)).toHaveLength(2);
  });
});
