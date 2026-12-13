// #4364 — Members → Products: a Product thumbnail opens the image + description modal
// only when the Product has an image, and a blank description is omitted.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { productImageTarget } from '@/app/[locale]/members/purchasedProductsView';

describe('productImageTarget (#4364)', () => {
  it('opens the full-size image with the description beneath it', () => {
    expect(productImageTarget({
      product_name: 'Locker Rental', product_image_url: 'https://img.test/l.webp',
      product_image_thumbnail_url: 'https://img.test/l-thumbnail.webp', product_description: 'A locker',
    })).toEqual({ name: 'Locker Rental', imageUrl: 'https://img.test/l.webp', description: 'A locker' });
  });

  it('falls back to the thumbnail when only it is stored', () => {
    expect(productImageTarget({ product_name: 'X', product_image_url: null, product_image_thumbnail_url: 'https://img.test/t.webp' })?.imageUrl)
      .toBe('https://img.test/t.webp');
  });

  it('omits a missing or blank description', () => {
    expect(productImageTarget({ product_name: 'X', product_image_url: 'https://img.test/a.webp', product_description: '  ' })?.description).toBeNull();
    expect(productImageTarget({ product_name: 'X', product_image_url: 'https://img.test/a.webp' })?.description).toBeNull();
  });

  it('opens nothing for a Product with no image', () => {
    expect(productImageTarget({ product_name: 'X', product_description: 'Text' })).toBeNull();
    expect(productImageTarget({ product_name: 'X', product_image_url: '', product_image_thumbnail_url: ' ' })).toBeNull();
  });

  it('draws a clickable thumbnail only for a Product with an image, and no "no description" line', () => {
    const src = readFileSync(join(__dirname, '../app/[locale]/members/MemberPurchasedProducts.tsx'), 'utf8');
    expect(src).toContain('{productImageTarget(item) ? (');
    expect(src).toContain('data-product-thumbnail-placeholder');
    expect(src).toContain('target={imageOf ? productImageTarget(imageOf) : null}');
    const modal = src.slice(src.indexOf('<ProfessionalServiceImageModal'), src.indexOf('/>', src.indexOf('<ProfessionalServiceImageModal')));
    expect(modal).not.toContain('noDescriptionLabel');
  });
});
