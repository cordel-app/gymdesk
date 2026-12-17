import { describe, expect, it } from 'vitest';
import { draftChanged, errorMessage, partiallySaved, runEditSession, type EditSessionStep } from '../lib/editSession';

// #4606 — one Save for every section of a plan card. The rules the issue states, derived from it
// rather than from the code: only changed sections are sent, an invalid field stops Save before
// anything is written, and a server error after a section was already written is the one case
// that may leave the plan half saved (and so asks for the dialog that reloads it).

function step(key: string, calls: string[], opts: Partial<EditSessionStep> & { fail?: boolean } = {}): EditSessionStep {
  return {
    key,
    dirty: opts.dirty ?? true,
    validate: opts.validate,
    save: async () => {
      calls.push(key);
      if (opts.fail) throw new Error(`${key} refused`);
    },
  };
}

describe('runEditSession (#4606)', () => {
  it('sends nothing when no section changed', async () => {
    const calls: string[] = [];
    const result = await runEditSession([step('general', calls, { dirty: false }), step('pricing', calls, { dirty: false })]);
    expect(result).toEqual({ ok: true, saved: [] });
    expect(calls).toEqual([]);
  });

  it('sends only the changed sections, in the order given', async () => {
    const calls: string[] = [];
    const result = await runEditSession([
      step('general', calls), step('pricing', calls, { dirty: false }), step('oneoff', calls),
    ]);
    expect(result).toEqual({ ok: true, saved: ['general', 'oneoff'] });
    expect(calls).toEqual(['general', 'oneoff']);
  });

  it('refuses before the first request when any changed section is invalid', async () => {
    const calls: string[] = [];
    const result = await runEditSession([
      step('general', calls),
      step('pricing', calls, { validate: () => 'Enter a price' }),
    ]);
    expect(result).toEqual({ ok: false, reason: 'invalid', key: 'pricing', message: 'Enter a price', saved: [] });
    expect(calls).toEqual([]);
  });

  it('does not validate a section that did not change', async () => {
    const calls: string[] = [];
    const result = await runEditSession([
      step('general', calls),
      step('centers', calls, { dirty: false, validate: () => 'Choose a center' }),
    ]);
    expect(result.ok).toBe(true);
    expect(calls).toEqual(['general']);
  });

  it('stops at the first server error, with nothing written when it is the first request', async () => {
    const calls: string[] = [];
    const result = await runEditSession([step('general', calls, { fail: true }), step('pricing', calls)]);
    expect(result.ok).toBe(false);
    expect(calls).toEqual(['general']);
    expect(partiallySaved(result)).toBe(false);
  });

  it('reports a partial save when a later request fails after another was written', async () => {
    const calls: string[] = [];
    const result = await runEditSession([step('general', calls), step('pricing', calls, { fail: true }), step('oneoff', calls)]);
    expect(result).toMatchObject({ ok: false, reason: 'failed', key: 'pricing', saved: ['general'] });
    expect(calls).toEqual(['general', 'pricing']);
    expect(partiallySaved(result)).toBe(true);
    expect(errorMessage(!result.ok && result.reason === 'failed' ? result.error : null, 'fallback')).toBe('pricing refused');
  });
});

describe('draftChanged / errorMessage', () => {
  it('compares drafts by value', () => {
    expect(draftChanged({ ids: [1, 2] }, { ids: [1, 2] })).toBe(false);
    expect(draftChanged({ ids: [1, 2] }, { ids: [2, 1] })).toBe(true);
  });

  it('falls back when the error carries no message', () => {
    expect(errorMessage(null, 'Something went wrong')).toBe('Something went wrong');
    expect(errorMessage({ message: '  ' }, 'Something went wrong')).toBe('Something went wrong');
  });
});
