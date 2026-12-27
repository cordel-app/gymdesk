// The admin tells the API who is impersonated: on every proxied request, and
// from the first render after a reload.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { ImpersonationProvider, useImpersonation } from '../context/ImpersonationContext';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('/api/proxy', () => {
  it('forwards who is impersonated, and not the selected center', async () => {
    vi.stubEnv('CORDEL_FITNESS_API_URL', 'http://api:3000');
    const upstream = vi.fn(async (_url: string, _init: RequestInit) => new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', upstream);
    const { GET } = await import('../app/api/proxy/[...path]/route');
    const req = new NextRequest('https://admin.test/api/proxy/members', {
      headers: {
        authorization: 'Bearer t', 'x-gym-id': 'g1', 'x-impersonate-as': 'user_1', 'x-locale': 'ca',
        'x-center-id': '4', cookie: '__session=abc',
      },
    });
    await GET(req, { params: Promise.resolve({ path: ['members'] }) });

    const sent = new Headers(upstream.mock.calls[0][1].headers);
    expect(sent.get('x-impersonate-as')).toBe('user_1');
    expect(sent.get('x-gym-id')).toBe('g1');
    expect(sent.has('x-center-id')).toBe(false);
    expect(sent.has('cookie')).toBe(false);
  });
});

describe('the first render after a reload', () => {
  function firstRender(stored: string | null) {
    vi.stubGlobal('window', {});
    vi.stubGlobal('sessionStorage', { getItem: () => stored });
    let seen: ReturnType<typeof useImpersonation> | undefined;
    const Probe = () => { seen = useImpersonation(); return null; };
    renderToString(createElement(ImpersonationProvider, null, createElement(Probe)));
    return seen!;
  }

  it('already names the impersonated person', () => {
    const seen = firstRender(JSON.stringify({ effectiveUserId: 'user_1' }));
    expect(seen.ready).toBe(false);
    expect(seen.impersonatedUserId).toBe('user_1');
  });

  it('names nobody without a stored session', () => {
    expect(firstRender(null).impersonatedUserId).toBeNull();
  });
});
