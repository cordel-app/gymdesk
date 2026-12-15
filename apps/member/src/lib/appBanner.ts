/**
 * #4452 part 2 — "Open in the app / Get the app" on the Members App website.
 *
 * Pure: what the banner is for a given browser, page and configuration. The
 * component (`components/AppBanner.tsx`) draws it and decides nothing.
 *
 * - **iPhone/iPad** get Apple's own Smart App Banner (`metadata.itunes`, the
 *   `apple-itunes-app` meta tag), never ours: Safari itself shows *Open* or
 *   *Get*. `appStoreItunes()` is the one place that tag's value is decided.
 * - **Android** gets this strip: *Open in the app* through the app's custom
 *   scheme (`validAppScheme()`, the invitation page's rule) at the current
 *   page, and *Get it on Google Play* from `NEXT_PUBLIC_MOBILE_PLAY_STORE_URL`.
 *   Where Chrome can tell (`navigator.getInstalledRelatedApps()`, over the
 *   manifest's `related_applications`), only the button that applies is shown.
 *
 * Rules: mobile browsers only, never inside the app (`isNative()`), never on
 * `/link` (it offers the app itself and its ticket is redeemed once), sign-in
 * or the payment return pages; dismissable, hidden for `APP_BANNER_DISMISS_DAYS`
 * once dismissed. Store ids and URLs are configuration, never literals
 * (`docs/mobile-app.md` design rule 1): no configuration, no banner.
 */

import { validAppScheme } from './openInApp';

/** How long a dismissed banner stays hidden. */
export const APP_BANNER_DISMISS_DAYS = 14;
export const APP_BANNER_DISMISSED_KEY = 'gd-app-banner-dismissed-at';

/** The first path segments after the locale that never show an app banner. */
export const APP_BANNER_EXCLUDED_SEGMENTS = ['link', 'sign-in', 'payment'] as const;

export type BannerPlatform = 'ios' | 'android';

export function bannerPlatform(userAgent: string | null | undefined): BannerPlatform | null {
  if (typeof userAgent !== 'string') return null;
  if (/Android/i.test(userAgent)) return 'android';
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'ios';
  return null;
}

/** Whether a page may carry an app banner (Apple's or ours). */
export function isAppBannerPath(pathname: string | null | undefined, locales: readonly string[]): boolean {
  if (typeof pathname !== 'string') return false;
  const segments = pathname.split('/').filter((s) => s.length > 0);
  if (segments.length > 0 && locales.includes(segments[0].toLowerCase())) segments.shift();
  const first = (segments[0] ?? '').toLowerCase();
  return !(APP_BANNER_EXCLUDED_SEGMENTS as readonly string[]).includes(first);
}

/** The App Store id when it is one (digits only), else `null`. */
export function validAppStoreId(id: string | null | undefined): string | null {
  const value = (id ?? '').trim();
  return /^\d{6,12}$/.test(value) ? value : null;
}

/** Next's `metadata.itunes` for the Smart App Banner, or `null` (no tag). */
export function appStoreItunes(id: string | null | undefined): { appId: string } | null {
  const appId = validAppStoreId(id);
  return appId ? { appId } : null;
}

/** The Play Store URL when it is a Play listing with a valid package id, else `null`. */
export function validPlayStoreUrl(url: string | null | undefined): string | null {
  return playStorePackageId(url) ? (url as string).trim() : null;
}

/** The package id a Play listing URL names (`…/details?id=<package>`), else `null`. */
export function playStorePackageId(url: string | null | undefined): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'play.google.com') return null;
  const id = parsed.searchParams.get('id') ?? '';
  return /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(id) ? id : null;
}

/** Whether a dismissal stored at `dismissedAt` (ms) still hides the banner at `now`. */
export function isDismissed(dismissedAt: string | null | undefined, now: number): boolean {
  const at = Number(dismissedAt);
  if (!dismissedAt || !Number.isFinite(at)) return false;
  return now - at < APP_BANNER_DISMISS_DAYS * 24 * 60 * 60 * 1000 && at <= now;
}

export interface AppBannerInput {
  native: boolean;
  userAgent: string | null | undefined;
  pathname: string | null | undefined;
  search?: string | null;
  locales: readonly string[];
  /** The stored dismissal timestamp (ms since epoch, as a string), or nothing. */
  dismissedAt: string | null | undefined;
  now: number;
  scheme: string | null | undefined;
  playStoreUrl: string | null | undefined;
  /** `getInstalledRelatedApps()`'s answer; `null` where the browser cannot tell. */
  installed: boolean | null;
}

export interface AppBanner {
  /** The app's own URL for the current page, or `null` (no Open button). */
  openUrl: string | null;
  /** The Play listing, or `null` (no Get button). */
  getUrl: string | null;
}

/** What our (Android) banner shows, or `null` when it must not be shown. */
export function appBanner(input: AppBannerInput): AppBanner | null {
  if (input.native) return null;
  if (bannerPlatform(input.userAgent) !== 'android') return null;
  if (!isAppBannerPath(input.pathname, input.locales)) return null;
  if (isDismissed(input.dismissedAt, input.now)) return null;
  const scheme = validAppScheme(input.scheme);
  const play = validPlayStoreUrl(input.playStoreUrl);
  let openUrl = scheme ? appSchemeUrl(scheme, input.pathname as string, input.search ?? '') : null;
  let getUrl = play;
  if (input.installed === true && openUrl) getUrl = null;
  if (input.installed === false && getUrl) openUrl = null;
  if (!openUrl && !getUrl) return null;
  return { openUrl, getUrl };
}

/**
 * The current page in the app's custom scheme: `<scheme>://<locale>/<rest>`,
 * the shape `appUrlOpenPath()` reads back (its first segment is the host).
 */
export function appSchemeUrl(scheme: string, pathname: string, search: string): string {
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const query = !search || search.startsWith('?') ? search : `?${search}`;
  return `${scheme}:/${path}${query}`;
}
