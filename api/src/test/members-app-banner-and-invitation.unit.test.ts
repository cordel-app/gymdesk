import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLERK_TICKET_ACCEPT_PATH,
  clerkFrontendApiHost,
  invitationRedirectUrl,
} from '../../../apps/member/src/lib/invitationRedirect';
import {
  APP_BANNER_DISMISS_DAYS,
  appBanner,
  appSchemeUrl,
  appStoreItunes,
  isAppBannerPath,
  playStorePackageId,
  type AppBannerInput,
} from '../../../apps/member/src/lib/appBanner';
import { webManifest } from '../../../apps/member/src/lib/webManifest';
import { appUrlOpenPath } from '../../../apps/member/src/lib/native';

// #4452 — the invitation email links to the Members App, and the Members website
// offers the app. In the API suite because CI runs `npm test` in `api/` only.

const HOST = 'clerk.members-fitness.example.com';
const PK = `pk_live_${Buffer.from(`${HOST}$`).toString('base64')}`;
const PK_TEST = `pk_test_${Buffer.from('happy-cat-12.clerk.accounts.dev$').toString('base64')}`;
const INVITE = `https://${HOST}${CLERK_TICKET_ACCEPT_PATH}?ticket=abc.def&redirect_url=https%3A%2F%2Fmembers.example.com%2Fes%2Flink%3Fgym_id%3D7`;

describe('the Clerk Frontend API host comes from the publishable key', () => {
  it('decodes a live and a test key', () => {
    expect(clerkFrontendApiHost(PK)).toBe(HOST);
    expect(clerkFrontendApiHost(PK_TEST)).toBe('happy-cat-12.clerk.accounts.dev');
  });
  it('refuses a malformed key', () => {
    expect(clerkFrontendApiHost(undefined)).toBeNull();
    expect(clerkFrontendApiHost('sk_live_abc')).toBeNull();
    expect(clerkFrontendApiHost(`pk_live_${Buffer.from(HOST).toString('base64')}`)).toBeNull(); // no `$`
  });
});

describe("/link follows only this deployment's Clerk invitation URL", () => {
  it('accepts the invitation URL in the fragment, raw or escaped', () => {
    expect(invitationRedirectUrl(`#${INVITE}`, PK)).toBe(new URL(INVITE).toString());
    expect(invitationRedirectUrl(`#${encodeURIComponent(INVITE)}`, PK)).toBe(new URL(INVITE).toString());
    expect(invitationRedirectUrl(`#${INVITE.replace(/&/g, '&amp;')}`, PK)).toBe(new URL(INVITE).toString());
  });
  it('decodes an HTML entity once, never twice', () => {
    // `&amp;#x3D;` is the escaped text `&#x3D;`, not `=`.
    const url = invitationRedirectUrl(`#https://${HOST}${CLERK_TICKET_ACCEPT_PATH}?ticket=a&amp;#x3D;b`, PK);
    expect(url).not.toBeNull();
    // Decoded twice it would read `ticket=a=b`; decoded once the ticket is `a`.
    expect(new URL(url!).searchParams.get('ticket')).toBe('a');
  });
  it('ignores another host, an open-redirect attempt or another path', () => {
    expect(invitationRedirectUrl(`#https://evil.example.com${CLERK_TICKET_ACCEPT_PATH}?ticket=x`, PK)).toBeNull();
    expect(invitationRedirectUrl(`#https://${HOST}.evil.example.com${CLERK_TICKET_ACCEPT_PATH}?ticket=x`, PK)).toBeNull();
    expect(invitationRedirectUrl(`#https://user@evil.example.com/v1/tickets/accept?ticket=x`, PK)).toBeNull();
    expect(invitationRedirectUrl(`#https://${HOST}/v1/client?ticket=x`, PK)).toBeNull();
    expect(invitationRedirectUrl(`#http://${HOST}${CLERK_TICKET_ACCEPT_PATH}?ticket=x`, PK)).toBeNull();
    expect(invitationRedirectUrl(`#javascript:alert(1)`, PK)).toBeNull();
  });
  it('ignores a missing ticket, a malformed value, an empty fragment or no key', () => {
    expect(invitationRedirectUrl(`#https://${HOST}${CLERK_TICKET_ACCEPT_PATH}`, PK)).toBeNull();
    expect(invitationRedirectUrl('#%E0%A4%A', PK)).toBeNull();
    expect(invitationRedirectUrl('#not a url', PK)).toBeNull();
    expect(invitationRedirectUrl('', PK)).toBeNull();
    expect(invitationRedirectUrl('#', PK)).toBeNull();
    expect(invitationRedirectUrl(`#${INVITE}`, undefined)).toBeNull();
  });
});

const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15';
const PLAY = 'https://play.google.com/store/apps/details?id=com.cordel.fitness';
const NOW = Date.UTC(2026, 11, 15, 12);

function input(over: Partial<AppBannerInput> = {}): AppBannerInput {
  return {
    native: false,
    userAgent: ANDROID,
    pathname: '/es/training',
    search: '?date=2026-12-15',
    locales: ['en', 'es', 'ca'],
    dismissedAt: null,
    now: NOW,
    scheme: 'com.cordel.fitness',
    playStoreUrl: PLAY,
    installed: null,
    ...over,
  };
}

describe('when the Android app banner shows', () => {
  it('shows both buttons on an Android browser when the browser cannot tell', () => {
    expect(appBanner(input())).toEqual({ openUrl: 'com.cordel.fitness://es/training?date=2026-12-15', getUrl: PLAY });
  });
  it('the Open URL reads back to the same page in the app', () => {
    expect(appUrlOpenPath(appSchemeUrl('com.cordel.fitness', '/es/training', '?date=2026-12-15'), 'en')).toBe('/es/training?date=2026-12-15');
  });
  it('shows only the button that applies when Chrome knows', () => {
    expect(appBanner(input({ installed: true }))).toEqual({ openUrl: expect.any(String), getUrl: null });
    expect(appBanner(input({ installed: false }))).toEqual({ openUrl: null, getUrl: PLAY });
  });
  it('never on a computer, an iPhone (Apple shows its own) or inside the app', () => {
    expect(appBanner(input({ userAgent: DESKTOP }))).toBeNull();
    expect(appBanner(input({ userAgent: IPHONE }))).toBeNull();
    expect(appBanner(input({ native: true }))).toBeNull();
  });
  it('never on /link, sign-in or the payment return pages', () => {
    for (const p of ['/es/link', '/en/sign-in', '/en/sign-in/factor-one', '/ca/payment/success', '/payment/error']) {
      expect(isAppBannerPath(p, ['en', 'es', 'ca'])).toBe(false);
      expect(appBanner(input({ pathname: p }))).toBeNull();
    }
    expect(isAppBannerPath('/es', ['en', 'es', 'ca'])).toBe(true);
    expect(isAppBannerPath('/es/linked-thing', ['en', 'es', 'ca'])).toBe(true);
  });
  it('stays hidden for the dismissal window, then comes back', () => {
    const day = 24 * 60 * 60 * 1000;
    expect(appBanner(input({ dismissedAt: String(NOW - day) }))).toBeNull();
    expect(appBanner(input({ dismissedAt: String(NOW - (APP_BANNER_DISMISS_DAYS + 1) * day) }))).not.toBeNull();
    expect(appBanner(input({ dismissedAt: 'garbage' }))).not.toBeNull();
  });
  it('needs configuration: no scheme drops Open, no Play URL drops Get, neither shows nothing', () => {
    expect(appBanner(input({ scheme: '' }))).toEqual({ openUrl: null, getUrl: PLAY });
    expect(appBanner(input({ playStoreUrl: undefined }))).toEqual({ openUrl: expect.any(String), getUrl: null });
    expect(appBanner(input({ scheme: 'not a scheme', playStoreUrl: 'https://example.com/?id=a.b' }))).toBeNull();
  });
});

describe('store configuration', () => {
  it('reads the package id from a Play listing only', () => {
    expect(playStorePackageId(PLAY)).toBe('com.cordel.fitness');
    expect(playStorePackageId('https://evil.example.com/store/apps/details?id=com.cordel.fitness')).toBeNull();
    expect(playStorePackageId('https://play.google.com/store/apps/details?id=nodots')).toBeNull();
    expect(playStorePackageId(undefined)).toBeNull();
  });
  it('emits the Smart App Banner only for a numeric App Store id', () => {
    expect(appStoreItunes('6845627368')).toEqual({ appId: '6845627368' });
    expect(appStoreItunes('')).toBeNull();
    expect(appStoreItunes('id684')).toBeNull();
  });
  it('lists the Play app in the manifest only when configured', () => {
    expect(webManifest(PLAY).related_applications).toEqual([{ platform: 'play', url: PLAY, id: 'com.cordel.fitness' }]);
    expect(webManifest(undefined)).not.toHaveProperty('related_applications');
    expect(webManifest(undefined).name).toBe('Cordel Fitness');
  });
});

describe('deployment wiring', () => {
  const root = join(__dirname, '../../..');
  it('the deploy workflow and the Dockerfile carry both store variables', () => {
    const wf = readFileSync(join(root, '.github/workflows/deploy-member.yml'), 'utf-8');
    const docker = readFileSync(join(root, 'apps/member/Dockerfile'), 'utf-8');
    for (const name of ['NEXT_PUBLIC_MOBILE_APP_STORE_ID', 'NEXT_PUBLIC_MOBILE_PLAY_STORE_URL']) {
      expect(wf).toContain(`${name}=\${{ vars.${name.replace('NEXT_PUBLIC_', '')} }}`);
      expect(docker).toContain(`ARG ${name}=`);
    }
  });
  it('the excluded segments drop the Smart App Banner', () => {
    for (const seg of ['link', 'sign-in', 'payment']) {
      expect(readFileSync(join(root, `apps/member/src/app/[locale]/${seg}/layout.tsx`), 'utf-8')).toContain('itunes: null');
    }
  });
});
