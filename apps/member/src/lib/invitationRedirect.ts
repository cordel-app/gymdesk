/**
 * #4452 — the invitation email links to this domain.
 *
 * Clerk's *Invitation* button used to point at Clerk's own ticket-accept URL,
 * which then redirects to `/{locale}/link?__clerk_ticket=…`. iOS and Android
 * open the app only for a link **tapped** on the app's domain, never for a
 * redirect, so the invitation always opened in the browser. The email template
 * now links to `/{locale}/link#<Clerk invitation URL>`: `/link` is one of the
 * paths that open the app (#1076), so the tap lands in the app, and the page
 * forwards the fragment to Clerk, which redirects back to `/link?__clerk_ticket=…`
 * inside the WebView (or the browser) exactly as before.
 *
 * Pure. Three answers are the rule rather than the implementation.
 *
 * **The URL travels in the fragment**, which no browser sends to any server, so
 * the ticket inside it is never written to an access log.
 *
 * **Only this deployment's own Clerk Frontend API host is followed**, and only
 * its ticket-accept path, over `https`. The host is derived from the publishable
 * key (`pk_test_` / `pk_live_` + base64 of `<host>$`), so there is no second
 * variable to keep in step, and anything else is ignored: the page can never be
 * used as an open redirect.
 *
 * **A template may hand the value over escaped** (percent-encoded, or with HTML
 * entities), so it is decoded once before it is judged; the judgement is made on
 * the parsed URL, never on the string.
 */

/** Clerk's endpoint that redeems an invitation ticket and redirects to the app. */
export const CLERK_TICKET_ACCEPT_PATH = '/v1/tickets/accept';

/** The Frontend API host a publishable key names, or `null` for a malformed key. */
export function clerkFrontendApiHost(publishableKey: string | null | undefined): string | null {
  const match = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec((publishableKey ?? '').trim());
  if (!match) return null;
  let decoded: string;
  try {
    const b64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    decoded = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
  } catch {
    return null;
  }
  if (!decoded.endsWith('$')) return null;
  const host = decoded.slice(0, -1).toLowerCase();
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/.test(host) ? host : null;
}

function unescapeFragment(raw: string): string {
  let value = raw.startsWith('#') ? raw.slice(1) : raw;
  value = value.trim();
  if (!/^https?:/i.test(value)) {
    try {
      value = decodeURIComponent(value);
    } catch {
      return '';
    }
  }
  // One pass, so an entity is decoded exactly once: `&amp;#x3D;` stays `&#x3D;`.
  return value.replace(/&(amp|#x3D|#61|#x2F|#47);/gi, (_match, entity: string) => HTML_ENTITIES[entity.toLowerCase()]);
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  '#x3d': '=',
  '#61': '=',
  '#x2f': '/',
  '#47': '/',
};

/**
 * The Clerk invitation URL to follow, from `/link`'s fragment, or `null` when
 * there is none or it is not this deployment's Clerk ticket-accept URL.
 */
export function invitationRedirectUrl(
  hash: string | null | undefined,
  publishableKey: string | null | undefined,
): string | null {
  if (typeof hash !== 'string' || !hash || hash === '#') return null;
  const host = clerkFrontendApiHost(publishableKey);
  if (!host) return null;
  const value = unescapeFragment(hash);
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.host.toLowerCase() !== host) return null;
  if (url.pathname !== CLERK_TICKET_ACCEPT_PATH) return null;
  if (!url.searchParams.get('ticket')) return null;
  return url.toString();
}
