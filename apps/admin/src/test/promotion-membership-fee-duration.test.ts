import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  MAX_MEMBERSHIP_FEE_DURATION_PERIODS,
  mfDurationOptions,
} from '../app/[locale]/promotions/membershipFeeDuration';

// #899 made the Membership Fee Benefit's Duration a selector; #3777 decoupled it from the
// Promotion's Free / Paid / Bonus timeline. The Duration is the benefit's own, counted in the
// assigned plan's billing periods, so the selector offers every Duration the API accepts whatever
// the Promotion's timeline is, and nothing clamps a saved Duration when the timeline shrinks.

const pageSrc = readFileSync(join(__dirname, '../app/[locale]/promotions/page.tsx'), 'utf8');
const apiSrc = readFileSync(join(__dirname, '../../../../api/src/domain/membershipFeeBenefitWindow.ts'), 'utf8');

describe('mfDurationOptions', () => {
  it('offers 1..MAX, independent of the Promotion timeline', () => {
    const options = mfDurationOptions();
    expect(options[0]).toBe(1);
    expect(options).toHaveLength(MAX_MEMBERSHIP_FEE_DURATION_PERIODS);
    expect(options).not.toContain(0);
  });

  it('mirrors the API maximum', () => {
    expect(apiSrc).toContain(`MAX_MEMBERSHIP_FEE_DURATION_PERIODS = ${MAX_MEMBERSHIP_FEE_DURATION_PERIODS};`);
  });
});

describe('the Duration control', () => {
  it('is a selector over mfDurationOptions, labelled in Plan billing periods', () => {
    const control = pageSrc.slice(
      pageSrc.indexOf('{membershipFeeName}'),
      pageSrc.indexOf('CHARGE_ACTIONS.map'),
    );
    expect(control).toContain('mfDurationOptions()');
    expect(control).not.toMatch(/type="number"[\s\S]*?duration_months/);
    expect(pageSrc).toContain("t('col_mf_duration')");
  });

  it('no longer clamps a Duration to the Promotion timeline', () => {
    expect(pageSrc).not.toContain('clampSavedMembershipFeeDuration');
    expect(pageSrc).not.toContain('mfMaxDurationMonths');
  });

  it('previews a Duration of its own on a Promotion with no timeline', () => {
    expect(pageSrc).toContain('mfHasOwnDuration');
  });
});
