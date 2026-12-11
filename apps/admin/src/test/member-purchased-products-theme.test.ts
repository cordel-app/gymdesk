import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cardDetailLabelStyle, cardDetailValueStyle, cardMutedTextStyle, cardSectionLabelStyle, cardSubLabelStyle,
} from '../components/formChrome';

// #4277 — the Members → Products read-only view reads every text role from the active Theme.
const src = readFileSync(join(__dirname, '../app/[locale]/members/MemberPurchasedProducts.tsx'), 'utf8');

describe('#4277: Members Products read-only text follows the Theme', () => {
  it('the shared detail styles take their colour from a Theme variable', () => {
    for (const style of [cardDetailLabelStyle, cardDetailValueStyle, cardMutedTextStyle, cardSectionLabelStyle, cardSubLabelStyle]) {
      expect(String(style.color)).toMatch(/^var\(--gd-/);
    }
  });

  it('the expanded sections are titled with the card section heading, not a dimmed copy', () => {
    expect(src).toContain("const sectionTitle: React.CSSProperties = { ...cardSectionLabelStyle, margin: '0 0 2px' };");
    expect(src).not.toMatch(/opacity: 0\.7/);
  });

  it('spells no fixed text colour', () => {
    expect(src).not.toMatch(/color: '#[0-9a-fA-F]{3,6}'/);
  });
});
