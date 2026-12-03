// #3890 — the blockers *Apply new price to assigned plans* reports are declared in the API and
// mirrored by the Admin, which words each one from its own locale key. Kept in step here
// (in the API suite, because CI runs `npm test` in `api/` only).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLAN_REPRICE_BLOCKERS, repriceBlockerOf } from '../domain/planRepriceBlocker';

const ADMIN = resolve(__dirname, '../../../apps/admin');

describe('plan reprice blockers (#3890)', () => {
  it('maps a refused reconfiguration onto a blocker, unknown refusals to not_applicable', () => {
    expect(repriceBlockerOf('in_flight')).toBe('in_flight');
    expect(repriceBlockerOf('edit_locked')).toBe('edit_locked');
    expect(repriceBlockerOf('expired')).toBe('draft_expired');
    expect(repriceBlockerOf('not_projected')).toBe('not_applicable');
    expect(repriceBlockerOf('conflict')).toBe('not_applicable');
  });

  it('the Admin mirrors the list and every locale words each blocker', () => {
    const mirror = readFileSync(resolve(ADMIN, 'src/app/[locale]/plans/applyPriceResult.ts'), 'utf8');
    const listed = /APPLY_PRICE_BLOCKERS = \[([^\]]*)\]/.exec(mirror)![1].match(/'([a-z_]+)'/g)!.map((s) => s.slice(1, -1));
    expect(listed).toEqual([...PLAN_REPRICE_BLOCKERS]);
    for (const locale of ['en', 'es', 'ca']) {
      const plans = JSON.parse(readFileSync(resolve(ADMIN, `locales/base/${locale}.json`), 'utf8')).plans;
      expect(plans.apply_price_refused, locale).toBeTruthy();
      for (const b of PLAN_REPRICE_BLOCKERS) expect(plans[`apply_price_blocker_${b}`], `${locale} ${b}`).toBeTruthy();
    }
  });
});
