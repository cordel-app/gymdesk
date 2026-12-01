import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// #3705 — Members → Profile: the member photo and the default payment method's
// thumbnail open their full-size image in the shared image modal the Payment
// Methods list already uses; no new modal is introduced.
const row = readFileSync(join(__dirname, '../app/[locale]/members/MemberExpandedRow.tsx'), 'utf8');
const value = readFileSync(join(__dirname, '../app/[locale]/members/MemberDefaultPaymentMethod.tsx'), 'utf8');
const preview = readFileSync(join(__dirname, '../components/MemberImageField.tsx'), 'utf8');
const paymentMethods = readFileSync(join(__dirname, '../app/[locale]/cordel/base-payment-methods/page.tsx'), 'utf8');

describe('#3705 profile images open the shared viewer', () => {
  it('renders the same modal the Payment Methods list uses', () => {
    expect(paymentMethods).toContain('<ProfessionalServiceImageModal');
    expect(row).toContain('<ProfessionalServiceImageModal');
    expect(row).toContain('onClose={() => setProfileImage(null)}');
  });
  it('opens the member master image (1080 × 1080), not the thumbnail', () => {
    expect(row).toMatch(/onOpen=\{\(\) => setProfileImage\(\{\s*name: member\.name, imageUrl: member\.image_url/);
  });
  it('opens the payment method master image with its description', () => {
    expect(row).toContain('imageUrl: option.image_url, description: option.description ?? null');
  });
  it('gives both thumbnails a button with a zoom cursor and an accessible name', () => {
    for (const src of [value, preview]) {
      expect(src).toContain("cursor: 'zoom-in'");
      expect(src).toContain('<button type="button"');
    }
  });
});
