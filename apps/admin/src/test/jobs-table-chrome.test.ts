import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  billingEventsCellStyle, billingEventsExpandedCellStyle, billingEventsHeaderCellStyle, billingEventsHeaderRowStyle,
  billingEventsRowStyle, billingEventsTableStyle,
} from '../app/[locale]/payments/billing-events/billingEventTableChrome';
import {
  jobsCellStyle, jobsExpandedCellStyle, jobsHeaderCellStyle, jobsHeaderRowStyle, jobsRowStyle, jobsTableStyle,
} from '../components/jobs/jobsTableChrome';

// #4489 — Cordel → Jobs wears the Billing Events table chrome: both of its tabs
// (Jobs and Log history) are `<table>`s dressed in the Billing Events styles,
// and the run actions (▶, Sandbox, Debug) stay where they were.

const SRC = join(__dirname, '..');
const PAGE = readFileSync(join(SRC, 'app', '[locale]', 'cordel', 'jobs', 'page.tsx'), 'utf8');
const OVERVIEW = readFileSync(join(SRC, 'components', 'jobs', 'JobsOverview.tsx'), 'utf8');

describe('#4489 Jobs table chrome', () => {
  it('is the Billing Events chrome itself, not a copy', () => {
    expect(jobsTableStyle).toBe(billingEventsTableStyle);
    expect(jobsHeaderRowStyle).toBe(billingEventsHeaderRowStyle);
    expect(jobsHeaderCellStyle).toBe(billingEventsHeaderCellStyle);
    expect(jobsCellStyle).toBe(billingEventsCellStyle);
    expect(jobsExpandedCellStyle).toBe(billingEventsExpandedCellStyle);
    expect(jobsRowStyle).toEqual(billingEventsRowStyle({ expanded: false, expandable: true, highlighted: false }));
  });

  // #4533: expanding a run must not change its own row's background, on either tab; only the
  // expanded cell below it wears the recessed surface.
  it('keeps a row\'s collapsed background while it is expanded', () => {
    const collapsedBackground = billingEventsRowStyle({ expanded: false, expandable: true, highlighted: false }).background;
    expect(jobsRowStyle.background).toBe(collapsedBackground);
    expect(jobsRowStyle.background).not.toBe(billingEventsRowStyle({ expanded: true, expandable: true, highlighted: false }).background);
    expect(jobsExpandedCellStyle.background).toBeDefined();
  });

  it.each([['Log history', PAGE], ['Jobs', OVERVIEW]])('the %s tab draws a table in that chrome, not a grid band', (_tab, src) => {
    expect(src).toContain('<table style={{ ...jobsTableStyle');
    expect(src).toContain('<tr style={jobsHeaderRowStyle}>');
    expect(src).toContain('style={jobsRowStyle}');
    expect(src).not.toContain('jobsRowStyle(');
    expect(src).toContain('style={jobsExpandedCellStyle}');
    expect(src).not.toContain('sortableHeaderBandStyle');
    expect(src).not.toContain('gridTemplateColumns');
  });

  it('keeps the Jobs tab’s run actions', () => {
    expect(OVERVIEW).toContain("(['sandbox', 'debug'] as const).map");
    expect(OVERVIEW).toContain('runNow(item.job, mode)');
    expect(OVERVIEW).toContain('runNow(item.job)');
  });
});
