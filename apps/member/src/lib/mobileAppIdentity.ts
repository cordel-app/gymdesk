/**
 * #4636 — which native app this page runs in, and what that app's gym looks
 * like. The I/O half of `lib/mobileApp.ts`.
 *
 * The app id is read once from the shell (`App.getInfo()` through
 * `lib/nativePlugins.ts`, the one module that may load a plugin) and kept in
 * memory: it cannot change while the page lives. In a browser there is no shell
 * and both answers are null, so nothing here changes the web app.
 *
 * Every request the app makes names the app (`withMobileAppHeader()`), which is
 * how the API keeps a gym's own app on that gym (#4629). The header is added
 * only once the id is known; the context load awaits it first, and every later
 * request runs after that load.
 */

import { appIdFromInfo, isNative } from './native';
import { loadAppInfo } from './nativePlugins';
import { MOBILE_APP_HEADER, brandingFromBody, brandingPath, type MobileAppBranding } from './mobileApp';

let appId: string | null = null;
let appIdPromise: Promise<string | null> | null = null;
let brandingPromise: Promise<MobileAppBranding | null> | null = null;

/** The app id the shell reports, or null in a browser. Resolved once. */
export function resolveMobileAppId(): Promise<string | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (!appIdPromise) {
    appIdPromise = (isNative() ? loadAppInfo().then(appIdFromInfo) : Promise.resolve(null))
      .then((id) => { appId = id; return id; })
      .catch(() => null);
  }
  return appIdPromise;
}

/** Adds the app header when the page runs in a native app whose id is known. */
export function withMobileAppHeader(headers: Record<string, string>): Record<string, string> {
  if (appId) headers[MOBILE_APP_HEADER] = appId;
  return headers;
}

/**
 * The branding of the app's gym, or null: in a browser, in an app no gym owns
 * (the API's 404) and when the API cannot be reached, which all leave the app
 * as it was. Read once per page.
 */
export function loadMobileAppBranding(): Promise<MobileAppBranding | null> {
  if (!brandingPromise) {
    brandingPromise = resolveMobileAppId().then(async (id) => {
      if (!id) return null;
      try {
        const res = await fetch(`/api/proxy${brandingPath(id)}`);
        return res.ok ? brandingFromBody(await res.json()) : null;
      } catch {
        return null;
      }
    });
  }
  return brandingPromise;
}
