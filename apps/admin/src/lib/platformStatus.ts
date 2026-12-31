/** #4874: Home's Platform Status card, from `GET /dashboard/platform-status`. */
export const PLATFORM_KEYS = ['admin_app', 'members_app'] as const;
export type PlatformKey = typeof PLATFORM_KEYS[number];
export type PlatformAvailability = 'online' | 'offline' | 'unknown';

/** How often the card asks again while Home is on screen. */
export const PLATFORM_STATUS_POLL_MS = 30_000;

export interface PlatformStatusResponse {
  platforms: Record<PlatformKey, { status: PlatformAvailability; active_users: number | null }>;
}

export interface PlatformRow { key: PlatformKey; status: PlatformAvailability; activeUsers: number | null }

/**
 * One row per platform, always both. With no answer (`null`: not read yet, or the last
 * read failed) a platform is unknown and so is its count: never a zero nobody counted.
 */
export function platformRows(res: PlatformStatusResponse | null): PlatformRow[] {
  return PLATFORM_KEYS.map((key) => {
    const p = res?.platforms?.[key];
    return { key, status: p?.status ?? 'unknown', activeUsers: p?.active_users ?? null };
  });
}

/** The badge tone of each state, among those `StatusBadge` already has. */
export const PLATFORM_BADGE: Record<PlatformAvailability, string> = {
  online: 'available',
  offline: 'failed',
  unknown: 'inactive',
};
