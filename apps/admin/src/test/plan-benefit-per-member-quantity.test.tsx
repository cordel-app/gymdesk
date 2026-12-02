import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  PER_MEMBER_QUANTITY_INPUT_MIN_WIDTH, ProductBenefitEditor, ProductBenefitView, benefitEditorQuantityTrackWidth,
} from '@/components/ProductBenefits';
import { ProductBenefitRow, ProductOption, isPerMemberBenefitRow, updateBenefitRow } from '@/lib/benefitEditing';
import en from '../../locales/base/en.json';

// #3750 — on a Membership Plan's benefit sections, an Individual Product's quantity is per covered
// member and reads `2 × Member`; a Family/Shared Product's is granted once and reads `2`.
const row = (sharing: string | null, quantity = 2): ProductBenefitRow => ({
  product_id: 1, quantity, product_name: 'Locker', product_type: 'service',
  product_billing_frequency: 'month', product_status: 'active', product_sharing_type: sharing,
});

const t = (key: string, values?: Record<string, unknown>) => {
  const text = String((en.plans as Record<string, unknown>)[key] ?? key);
  return text.replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
};

const render = (rows: ProductBenefitRow[], showPerMemberQuantity = true) => renderToStaticMarkup(createElement(
  NextIntlClientProvider as any, { locale: 'en', messages: en, timeZone: 'UTC' },
  createElement(ProductBenefitView as any, { t, emptyKey: 'no_benefits', rows, showFrequency: false, showPerMemberQuantity }),
));

describe('Plan benefit quantity per member (#3750)', () => {
  it('marks an Individual row only', () => {
    expect(isPerMemberBenefitRow(row('individual'))).toBe(true);
    expect(isPerMemberBenefitRow(row('shared'))).toBe(false);
    expect(isPerMemberBenefitRow(row(null))).toBe(false);
  });

  it('shows `2 × Member` beside an Individual quantity and a bare quantity for a Shared one', () => {
    expect(render([row('individual')])).toContain('2 × Member');
    const shared = render([row('shared')]);
    expect(shared).not.toContain('× Member');
    expect(shared).toContain('>2<');
  });

  it('says nothing per member outside the Plan sections', () => {
    expect(render([row('individual')], false)).not.toContain('× Member');
  });

  it('takes the Sharing Type of a Product chosen in the editor', () => {
    const options: ProductOption[] = [
      { id: 2, name: 'Box', type: 'service', billing_frequency: 'month', status: 'active', benefit_category: 'periodical', sharing_type: 'shared' },
    ];
    let draft = [row('individual')];
    updateBenefitRow((fn) => { draft = fn(draft); }, options, 0, { product_id: 2 });
    expect(draft[0].product_sharing_type).toBe('shared');
    expect(isPerMemberBenefitRow(draft[0])).toBe(false);
  });

  // #3767 — the editable `[ 2 ] × Member` cell must leave the number visible.
  it('widens the editor quantity track for the per-member suffix and keeps the input a real width', () => {
    const plain = benefitEditorQuantityTrackWidth({ quantityColumn: 'quantity', showPerMemberQuantity: false });
    const perMember = benefitEditorQuantityTrackWidth({ quantityColumn: 'quantity', showPerMemberQuantity: true });
    // Room for the input at its minimum, the gap and the longest suffix (`× Miembro`, ~75px).
    expect(perMember).toBeGreaterThanOrEqual(PER_MEMBER_QUANTITY_INPUT_MIN_WIDTH + 4 + 80);
    expect(perMember).toBeGreaterThan(plain);
    expect(benefitEditorQuantityTrackWidth({ quantityColumn: 'duration', showPerMemberQuantity: false })).toBe(120);

    const html = renderToStaticMarkup(createElement(
      NextIntlClientProvider as any, { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(ProductBenefitEditor as any, {
        t, addKey: 'add_benefit', draft: [row('individual', 12)], setDraft: () => {}, categoryItems: [],
        showFrequency: false, showPerMemberQuantity: true,
      }),
    ));
    expect(html).toContain('× Member');
    expect(html).toContain(`min-width:${PER_MEMBER_QUANTITY_INPUT_MIN_WIDTH}px`);
    expect(html).toContain(`${perMember}px`);
  });
});
