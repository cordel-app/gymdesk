import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #2093 stage 4 — the Plans card and the Assigned Plan card validate and shape benefit sections
// through the one engine (`lib/benefitEditing.ts`), so the two editors cannot drift. #4606: both now
// save through the card's one edit session, which validates every section before the first request.
// Source scan: apps/admin has no component-test infra.
const read = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8');

const PLANS = read('app', '[locale]', 'plans', 'page.tsx');
const ASSIGNED = read('components', 'assignedPlan', 'AssignedPlanConfiguration.tsx');

describe('Plans and Assigned Plan editors share one engine (#2093)', () => {
  it.each([
    ['Plans page', PLANS],
    ['Assigned Plan card', ASSIGNED],
  ])('%s validates with invalidBenefitValueRow and sends toBenefitItems', (_n, src) => {
    expect(src).toMatch(/invalidBenefitValueRow\(/);
    expect(src).toMatch(/toBenefitItems\(/);
  });

  it('the Plans card saves through runEditSession, the Assigned Plan card through its registry (#4606)', () => {
    expect(PLANS).toMatch(/runEditSession\(/);
    expect(ASSIGNED).toMatch(/useEditSessionStep\(/);
  });
});
