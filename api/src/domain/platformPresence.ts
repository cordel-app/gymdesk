/**
 * #4874: the rules of Home's Platform Status card.
 *
 * A user is **active** on a platform of a gym while at least one of their open tabs
 * (or the app on their phone) has sent a heartbeat in the last
 * `PRESENCE_WINDOW_SECONDS`. The apps send one every 45 seconds; the window leaves
 * room for a lost one and for browsers that slow a background tab's timers to one a
 * minute. A user with several tabs or devices is one user.
 */
export const PRESENCE_PLATFORMS = ['admin_app', 'members_app'] as const;
export type PresencePlatform = typeof PRESENCE_PLATFORMS[number];

export const PRESENCE_WINDOW_SECONDS = 120;

/** `unknown`: this deployment does not say where the app is, so nobody can tell. */
export type PlatformAvailability = 'online' | 'offline' | 'unknown';

export interface PlatformStatus {
  status: PlatformAvailability;
  /** Distinct users connected to the gym; `null` when it could not be read, never 0. */
  active_users: number | null;
}

/** The client's random connection id: 32 lowercase hex characters. */
export function isConnectionId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}
