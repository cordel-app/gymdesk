import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #3537 stage 2 — Pay and Cancel on a purchase awaiting payment belong to the Purchases tab
// only. #4574 — My Products lists recurring Products only, so a one-time purchase is no longer
// a card there at all (it is listed, with its status and actions, on the Purchases tab). In the
// API suite for #1009's reason: CI runs `npm test` in `api/` only.

const MEMBER = join(__dirname, '..', '..', '..', 'apps', 'member');

function source(...parts: string[]): string {
  return readFileSync(join(MEMBER, ...parts), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

const page = source('src', 'app', '[locale]', 'membership', 'page.tsx');
const history = source('src', 'components', 'PurchaseHistoryList.tsx');

function myProducts(): string {
  const start = page.indexOf('function renderMyProducts(');
  expect(start).toBeGreaterThan(-1);
  const end = page.indexOf('\n  }\n', start);
  return page.slice(start, end);
}

describe('#3537 stage 2, #4574 — My Products and the Purchases tab', () => {
  it('lists no one-time purchase card in My Products, and offers no purchase action there', () => {
    const section = myProducts();
    expect(page).not.toContain('ownPurchaseCardItems');
    expect(section).toContain('myProductsLines(');
    expect(section).not.toContain('setCancellingPurchase');
  });

  it('keeps Pay and Cancel on the Purchases tab', () => {
    expect(page).toContain('onPay={payHistoryPurchase}');
    expect(page).toMatch(/onCancel=\{\(p\) =>/);
    expect(history).toContain("text('purchases.pay')");
    expect(history).toContain("text('purchases.cancel')");
  });
});
