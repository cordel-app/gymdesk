// #4340 — the Member card's Membership Plans and Products tables read their
// cell text from the Theme's Tables section, and spell no grey of their own.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { DataTable } from '@/components/DataTable';

const plansSrc = readFileSync(join(__dirname, '../components/assignedPlan/AssignedPlansTable.tsx'), 'utf8');
const productsSrc = readFileSync(join(__dirname, '../app/[locale]/members/MemberPurchasedProducts.tsx'), 'utf8');

function renderTable(themedCellText: boolean): string {
  return renderToStaticMarkup(createElement(DataTable<{ id: number; name: string }>, {
    columns: [{ header: 'Name', mobile: 'name', render: (row) => row.name }],
    rows: [{ id: 1, name: 'Gold' }],
    rowKey: (row) => row.id,
    loadingText: '',
    emptyText: '',
    themedCellText,
  }));
}

describe('#4340: Member card tables follow the Theme table styles', () => {
  it('a themed DataTable draws its cells in the Cell Text Color and Cell Font Size', () => {
    const html = renderTable(true);
    expect(html).toContain('var(--gd-cell-text, inherit)');
    expect(html).toContain('var(--gd-cell-font-size, 1em)');
  });

  it('an un-themed DataTable is unchanged', () => {
    expect(renderTable(false)).not.toContain('--gd-cell-text');
  });

  it('both tables opt into the themed cells, and Products takes the Plans header type', () => {
    expect(plansSrc).toMatch(/\bthemedCellText\b/);
    expect(productsSrc.match(/^\s+themedCellText$/gm)).toHaveLength(2);
    expect(productsSrc.match(/^\s+referenceHeader$/gm)).toHaveLength(2);
  });

  it('neither table spells a literal text colour', () => {
    for (const src of [plansSrc, productsSrc]) {
      expect(src).not.toMatch(/color: '#[0-9a-fA-F]{3,6}'/);
    }
  });

  it('their muted cells use the Theme\'s Muted Cell Text, never the card\'s muted text', () => {
    expect(plansSrc).toContain('listMutedCellTextStyle');
    expect(productsSrc).not.toContain('cardMutedTextStyle');
    expect(productsSrc).toContain('<small data-price-breakdown style={listMutedCellTextStyle}>');
  });
});
