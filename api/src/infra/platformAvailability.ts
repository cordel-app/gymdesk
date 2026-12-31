import type { PlatformAvailability, PresencePlatform } from '../domain/platformPresence';

/**
 * #4874: whether each web app answers, asked from the API at the address its deploy
 * already gives it. Any answer below 500 (a redirect to sign-in included) is the app
 * answering; a 5xx, a refused connection or a timeout is not. The answer is the same
 * for every gym, so it is kept for a short time and shared by every viewer.
 */
const PROBE_TIMEOUT_MS = 3_000;
const CACHE_MS = 20_000;

const URL_VARIABLE: Record<PresencePlatform, string> = {
  admin_app: 'CORDEL_FITNESS_ADMIN_URL',
  members_app: 'CORDEL_FITNESS_MEMBERS_URL',
};

export function createAvailabilityReader(now: () => number = Date.now) {
  const cache = new Map<PresencePlatform, { url: string; until: number; answer: Promise<PlatformAvailability> }>();

  async function probe(url: string): Promise<PlatformAvailability> {
    try {
      const res = await fetch(url, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      await res.body?.cancel().catch(() => undefined);
      return res.status < 500 ? 'online' : 'offline';
    } catch {
      return 'offline';
    }
  }

  return async function read(platform: PresencePlatform): Promise<PlatformAvailability> {
    const url = process.env[URL_VARIABLE[platform]]?.trim();
    if (!url) return 'unknown';
    const held = cache.get(platform);
    if (held && held.url === url && held.until > now()) return held.answer;
    const answer = probe(url);
    cache.set(platform, { url, until: now() + CACHE_MS, answer });
    return answer;
  };
}

export const readPlatformAvailability = createAvailabilityReader();
