// #3254 / #3270 — a line's Source label is decided from its persisted `source` alone: Plan, Product,
// or none (`—`) for a line no source applies to, never a guess from anything else.
import { describe, expect, it } from 'vitest';
import { lineSourceLabelKey } from '@/lib/billingEventLineSource';

describe('lineSourceLabelKey', () => {
  it('labels each line of a mixed charge by its own source', () => {
    expect(['plan', 'product', null].map(lineSourceLabelKey)).toEqual(['line_source_plan', 'line_source_product', null]);
  });

  it('reads an unknown or missing source as none', () => {
    expect(lineSourceLabelKey(undefined)).toBeNull();
    expect(lineSourceLabelKey('service')).toBeNull();
  });
});
