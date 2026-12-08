import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// #4091 — the create-plan form asks none of Lifecycle Status, Enrollment Status
// or Tax Rate: a new plan takes the API's defaults (Draft, Staff Only, the gym's
// default tax rate) and each stays editable after creation.
describe('#4091 Plan create form', () => {
  const page = readFileSync(resolve(__dirname, '../app/[locale]/plans/page.tsx'), 'utf8');
  const start = page.indexOf('async function saveInlineNew()');
  const save = page.slice(start, page.indexOf('// ─── Delete', start));

  it('sends no lifecycle, enrollment or tax rate on create', () => {
    expect(start).toBeGreaterThan(-1);
    expect(save).toContain("apiFetch<Plan>('/membership-plans'");
    expect(save).not.toMatch(/lifecycle_status:/);
    expect(save).not.toMatch(/enrollment_status:/);
    expect(save).not.toMatch(/tax_rate_id:/);
  });

  it('renders no control for them in the inline create card', () => {
    expect(page).not.toMatch(/inlineNew\.(lifecycle_status|enrollment_status|tax_rate_id)/);
  });
});
