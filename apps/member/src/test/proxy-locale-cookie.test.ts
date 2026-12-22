import { describe, expect, it, vi } from 'vitest';

// Clerk needs a real key and session; the language rule under test comes after it.
vi.mock('@clerk/nextjs/server', () => ({
  clerkMiddleware: (handler: any) => (req: any) => handler({ protect: async () => {} }, req),
  createRouteMatcher: () => () => true,
}));

import { NextRequest } from 'next/server';
import proxy from '../proxy';

async function visit(path: string, headers: Record<string, string>) {
  const res = (await (proxy as any)(new NextRequest(`https://members.test${path}`, { headers }))) as any;
  return { cookie: res.cookies.get('NEXT_LOCALE'), location: res.headers.get('location') };
}

describe('the remembered language', () => {
  it('follows a client navigation to another language, for a year', async () => {
    const { cookie } = await visit('/ca/profile', { 'accept-language': 'es', 'sec-fetch-dest': 'empty', cookie: 'NEXT_LOCALE=es' });
    expect(cookie).toMatchObject({ value: 'ca', maxAge: 31536000 });
  });

  it('is where the payment return lands, query kept', async () => {
    const { location } = await visit('/payment/success?purpose=card_update', { 'accept-language': 'es', cookie: 'NEXT_LOCALE=ca' });
    expect(new URL(location!).pathname).toBe('/ca/payment/success');
    expect(new URL(location!).search).toBe('?purpose=card_update');
  });

  it('falls back to the browser language with no cookie', async () => {
    const { location } = await visit('/payment/success', { 'accept-language': 'es' });
    expect(new URL(location!).pathname).toBe('/es/payment/success');
  });
});
