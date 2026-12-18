import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4611 — in a Plan's items list every cell of an item row is vertically
// centred, so the Product (thumbnail + name) and the Included toggle line up
// with Member, Quantity, Frequency, Benefit and the prices. apps/admin has no
// component-test infra for this table's styles, so this pins the wiring by
// source scan.
const src = readFileSync(join(__dirname, '..', 'components', 'ProductBenefits.tsx'), 'utf8');

describe('#4611 Plan item rows are vertically centred', () => {
  it('centres every item cell of the read-only/edit view table', () => {
    const tdSt = src.slice(src.indexOf('const tdSt'), src.indexOf('};', src.indexOf('const tdSt')));
    expect(tdSt).toContain("verticalAlign: 'middle'");
    expect(tdSt).not.toContain("verticalAlign: 'top'");
    expect(src).toMatch(/<td key=\{col\.key\} style=\{\{ \.\.\.tdSt, textAlign: col\.align \}\}>/);
  });

  it('centres the editable grid rows too', () => {
    expect(src).toMatch(/gap: '6px 12px', alignItems: 'center'/);
  });
});
