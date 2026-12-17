/**
 * #4606 — one Edit, one Save, one Cancel for a whole card.
 *
 * A card in Edit mode holds a draft for every editable section at once, and its single Save
 * persists them together. The API keeps one endpoint per section, so Save is a sequence of
 * requests; this module is the order and the rules of that sequence, and nothing else:
 *
 * 1. Only the sections whose draft differs from what was loaded are sent (`dirty`).
 * 2. Every dirty section is validated before the first request, so an invalid field never
 *    leaves the others half saved.
 * 3. The requests go out one at a time, in the order given, and the first failure stops them.
 *
 * A failure on the first request has written nothing: the card stays in Edit mode with every
 * draft intact. A failure after a section was already saved may have left the plan between the
 * two states, which is what `partiallySaved()` tells the card, so it can say so and offer to
 * reload the plan instead of resending drafts measured against stale values.
 */

export interface EditSessionStep {
  /** Names the section, for the caller's own messages. */
  key: string;
  /** Whether the draft differs from what was loaded. A clean step is neither validated nor sent. */
  dirty: boolean;
  /** A message for the first problem in the draft, or null when it can be sent. */
  validate?: () => string | null;
  /** Persists the draft. A rejection stops the session. */
  save: () => Promise<void>;
}

export type EditSessionResult =
  | { ok: true; saved: string[] }
  | { ok: false; reason: 'invalid'; key: string; message: string; saved: [] }
  | { ok: false; reason: 'failed'; key: string; error: unknown; saved: string[] };

export async function runEditSession(steps: EditSessionStep[]): Promise<EditSessionResult> {
  const dirty = steps.filter((s) => s.dirty);
  for (const step of dirty) {
    const message = step.validate?.() ?? null;
    if (message != null) return { ok: false, reason: 'invalid', key: step.key, message, saved: [] };
  }
  const saved: string[] = [];
  for (const step of dirty) {
    try {
      await step.save();
    } catch (error) {
      return { ok: false, reason: 'failed', key: step.key, error, saved };
    }
    saved.push(step.key);
  }
  return { ok: true, saved };
}

/** A request failed after another section was already written. */
export function partiallySaved(result: EditSessionResult): boolean {
  return !result.ok && result.reason === 'failed' && result.saved.length > 0;
}

/** Whether a draft differs from the values it was seeded with. Drafts are plain data. */
export function draftChanged(initial: unknown, draft: unknown): boolean {
  return JSON.stringify(initial) !== JSON.stringify(draft);
}

/** The message an error carries, for the dialog's detail line. */
export function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    const message = (error as { message: string }).message.trim();
    if (message !== '') return message;
  }
  return fallback;
}
