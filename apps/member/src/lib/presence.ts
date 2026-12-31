/**
 * #4874: the heartbeat that says this tab is open in a gym (`PUT /me/presence/:id`), read by
 * Home's Platform Status card in the Admin App. Mirrored in the other app's `lib/presence.ts`;
 * the API decides what counts as active (`domain/platformPresence.ts`).
 */
export const PRESENCE_HEARTBEAT_MS = 45_000;

export const presencePath = (connectionId: string) => `/me/presence/${connectionId}`;

/** One tab's own id, so closing it never disconnects the user's other tabs. */
export function newConnectionId(): string {
  // Not `crypto.randomUUID()`: it does not exist on a plain-http address such as a phone on the LAN.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Sends `beat` now, every `PRESENCE_HEARTBEAT_MS` and when the page is shown again;
 * `leave` when the page goes away or the returned function is called. A beat that fails is
 * only a missed one: nothing is shown and the next one is on its way.
 */
export function startPresence(beat: () => Promise<unknown>, leave: () => void): () => void {
  const send = () => { void beat().catch(() => undefined); };
  const onVisible = () => { if (!document.hidden) send(); };
  send();
  const timer = setInterval(send, PRESENCE_HEARTBEAT_MS);
  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', onVisible);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    clearInterval(timer);
    window.removeEventListener('pagehide', leave);
    window.removeEventListener('pageshow', onVisible);
    document.removeEventListener('visibilitychange', onVisible);
    leave();
  };
}
