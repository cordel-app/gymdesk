import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #3957 — the Promotion form's list of Membership Plans a Promotion may apply
// to read "Cuotas adecuadas" in Spanish (fees/quotas, not plans). The label
// names plans in every language; the key and the selection logic did not move.

const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');

function promotions(code: string): Record<string, string> {
  const messages = JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8'));
  return messages.promotions as Record<string, string>;
}

describe('Promotions — eligible plans label (#3957)', () => {
  it('reads "Planes compatibles" in Spanish', () => {
    expect(promotions('es').section_suitable_plans).toBe('Planes compatibles');
  });

  it('names plans, never fees or quotas, in every language', () => {
    expect(promotions('en').section_suitable_plans).toBe('Suitable Membership Plans');
    expect(promotions('ca').section_suitable_plans).toBe('Plans compatibles');
    for (const code of ['es', 'ca']) {
      const p = promotions(code);
      for (const key of ['section_suitable_plans', 'no_suitable_plans_selected']) {
        expect(p[key]).not.toMatch(/cuotas|quotes/i);
        expect(p[key]).toMatch(/plan/i);
      }
    }
  });
});
