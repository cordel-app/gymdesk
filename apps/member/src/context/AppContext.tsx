'use client';

import { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { useAuth, useUser } from '@clerk/nextjs';
import { useImpersonation } from '@/context/ImpersonationContext';
import type { MembersImages } from '@/lib/membersBackground';
import { MEMBER_ACCESS_REVOKED_EVENT, readAccessRevocation, type MemberAccessRevocation } from '@/lib/memberAccessRevoked';
import { GYM_MAINTENANCE_EVENT, readGymMaintenance, type GymMaintenance } from '@/lib/gymMaintenance';
import { loadMobileAppBranding, resolveMobileAppId, withMobileAppHeader } from '@/lib/mobileAppIdentity';
import type { MobileAppBranding } from '@/lib/mobileApp';
import { UNREAD_COUNT_POLL_MS } from '@/lib/unreadAlertBadge';
import type { MembersAppFeatures } from '@/lib/membersAppFeatures';
import { paymentTermsUrl } from '@/lib/paymentTerms';
import { enterMemberModeOutcome, isMemberModeUnavailable, isSupportMode, readMemberModeEligibility, setMemberModeActive, useMemberModeActive, withMemberModeHeader, type EnterMemberModeOutcome } from '@/lib/memberMode';

const ACTIVE_GYM_KEY = 'activeGymId';

export interface MemberProfile {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  clerk_user_id: string;
  /**
   * #1039: the member's own default language for the Members App, or `null` for
   * "no preference" — in which case the app's own default applies and nothing
   * is written. `MemberLocalePreference` is the one consumer.
   */
  preferred_locale: string | null;
  /**
   * #1374/#1375: the member's profile image (the R2 URL), and the
   * `modified_at` the avatar is cache-busted on, since the key is deterministic.
   * `MemberAvatar` is the one consumer.
   */
  image_url?: string | null;
  /** #1449: the 256 × 256 thumbnail the avatar draws; falls back to `image_url`. */
  image_thumbnail_url?: string | null;
  modified_at?: string | null;
  /** #4451: the name as its two fields (`name` is their composition). */
  first_name?: string | null;
  last_name?: string | null;
  gender?: string | null;
  nif_nie_passport?: string | null;
  emergency_contact?: string | null;
  /**
   * #4451 stage 4: the required profile fields the Member has not filled in yet,
   * as the API decides them. `ProfileCompletionGate` is the one consumer.
   */
  profile_missing_fields?: string[];
}

export interface MemberCenter {
  id: number;
  name: string;
  is_default: boolean;
}

export interface MemberGymTheme {
  id: string;
  name: string;
  status: string;
  has_logo: boolean;
  logo_updated_at: string | null;
  /** #713: R2 URL of the logo when it is stored in the gym's Cloudflare folder. */
  logo_url: string | null;
  /** #2157: the symbol-only logo, used as the favicon. */
  logo_symbol_url?: string | null;
  logo_contains_gym_name: boolean;
  /**
   * #725: the six Members App background images, already resolved to URLs by
   * the API. `null` for a slot the theme does not configure — the Members App
   * then shows the theme background colour and resolves nothing further.
   */
  members_images: MembersImages | null;
  tokens: Record<string, any> | null;
}

export interface GymOption {
  id: string;
  name: string;
  theme: MemberGymTheme | null;
  /** #4053: the gym's Members App feature toggles, every key resolved; not the theme's. */
  members_app_features?: MembersAppFeatures;
  /** #4192/#4191: the gym's Terms & Conditions URL (a valid http(s) URL, else null). */
  terms_conditions_url?: string | null;
}

interface AppContextValue {
  gymId: string | null;
  gymName: string | null;
  gyms: GymOption[];
  switchGym: (id: string) => Promise<void>;
  member: MemberProfile | null;
  /**
   * #1039: replaces the cached profile with the row a write returned. The
   * Language selector needs it because the stored preference is what
   * `MemberLocalePreference` redirects on — leaving the cache stale would have
   * it bounce the member straight back to the language they just left.
   */
  updateMember: (profile: MemberProfile) => void;
  isLinked: boolean;
  loading: boolean;
  /**
   * #1073 (mobile app WP2): the member's context could not be loaded — the API
   * was unreachable or answered a server error. It is deliberately **not** set by
   * an authorization answer (a bare superadmin's 403 on `/me/profile`, a visitor
   * with no gyms): those are states the app already renders. `NativeAppState` is
   * the one consumer, and `reload()` is the only way out of it.
   */
  loadError: boolean;
  /**
   * the API answered 429 to the context load. Not `loadError` (the gym is
   * reachable) and not an authorization answer: the member is signed in and
   * their budget is spent, which an empty Home must not pretend is "no plan".
   */
  rateLimited: boolean;
  /** Re-runs the context load, keeping the Clerk session. */
  reload: () => void;
  /**
   * #2681: the API refused the member because their Access Rights are
   * `revoked`. Set from the context load and from any later `apiFetch` refusal
   * (a revocation while the app is open); cleared by a successful load, which is
   * how a grant restores the app. `MemberAccessGate` is the one consumer.
   */
  accessRevoked: MemberAccessRevocation | null;
  /**
   * #3614: the gym is in Maintenance. Set from the context load and from any
   * later `apiFetch` refusal; cleared by a successful load, which is how a manual
   * return to Active restores the app. `MemberAccessGate` is the one consumer.
   */
  gymMaintenance: GymMaintenance | null;
  /**
   * #4636: the gym this native app belongs to and its branding, when the page
   * runs in a gym's own app; null in a browser and in an app no gym owns.
   * Known before anyone signs in (the sign-in screen is branded with it).
   */
  appBranding: MobileAppBranding | null;
  /** Whether `appBranding` is known, null included: until then no brand is shown (#4631). */
  appBrandingResolved: boolean;
  centers: MemberCenter[];
  activeCenterId: number | null;
  setActiveCenterId: (id: number) => void;
  theme: MemberGymTheme | null;
  /** #4053: the active gym's Members App feature toggles (lib/membersAppFeatures.ts). */
  membersAppFeatures: MembersAppFeatures;
  /** #4191: the active gym's Terms & Conditions URL, linked from the payment consent. */
  termsConditionsUrl: string | null;
  isSuperadmin: boolean;
  /**
   * #4291: a superadmin acting as nobody — neither impersonating nor in Member
   * mode. Every "is this the support view" question asks this, never
   * `isSuperadmin` alone.
   */
  supportMode: boolean;
  /** #4291: a superadmin acting as their own linked member of this gym. */
  memberMode: boolean;
  /**
   * #4291: asks the API to act as the signed-in user's own linked member of the
   * current gym. Refused (`unavailable`) when no live member is linked to the
   * account here, which keeps Support Mode.
   */
  enterMemberMode: () => Promise<EnterMemberModeOutcome>;
  /**
   * #4328: whether the signed-in superadmin's account is linked to a live
   * member of the current gym, as the API answers it in Support Mode. `null`
   * while loading or when it cannot be determined; the Member mode button is
   * enabled only for `true`. A UX hint — the API checks every request itself.
   */
  memberModeEligible: boolean | null;
  /** #4291: back to Support Mode, without signing out. */
  exitMemberMode: () => void;
  unreadNotifications: number;
  refreshUnreadCount: () => void;
}

const AppContext = createContext<AppContextValue>({
  gymId: null,
  gymName: null,
  gyms: [],
  switchGym: async () => {},
  member: null,
  updateMember: () => {},
  isLinked: false,
  loading: true,
  loadError: false,
  rateLimited: false,
  reload: () => {},
  accessRevoked: null,
  gymMaintenance: null,
  appBranding: null,
  appBrandingResolved: false,
  centers: [],
  activeCenterId: null,
  setActiveCenterId: () => {},
  theme: null,
  membersAppFeatures: null,
  termsConditionsUrl: null,
  isSuperadmin: false,
  supportMode: false,
  memberMode: false,
  enterMemberMode: async () => 'error',
  memberModeEligible: null,
  exitMemberMode: () => {},
  unreadNotifications: 0,
  refreshUnreadCount: () => {},
});

export function AppProvider({ children }: { children: ReactNode; gymId?: string | null }) {
  const { getToken, isSignedIn, isLoaded } = useAuth();
  const { user } = useUser();
  const { session: impersonationSession, ready: impersonationReady } = useImpersonation();
  const impersonateAs = impersonationSession?.effectiveUserId ?? null;
  const isSuperadmin = user?.publicMetadata?.platform_role === 'superadmin';
  // #4291: Member mode only means anything for a superadmin who is not
  // impersonating; the flag lives in memory, so every app entry starts in
  // Support Mode.
  const memberModeFlag = useMemberModeActive();
  const memberMode = isSuperadmin && !impersonateAs && memberModeFlag;
  const supportMode = isSupportMode({ isSuperadmin, impersonating: !!impersonateAs, memberMode });

  const [gyms, setGyms] = useState<GymOption[]>([]);
  const [gymId, setGymId] = useState<string | null>(null);
  const [gymName, setGymName] = useState<string | null>(null);
  const [theme, setTheme] = useState<MemberGymTheme | null>(null);
  const [membersAppFeatures, setMembersAppFeatures] = useState<MembersAppFeatures>(null);
  const [termsConditionsUrl, setTermsConditionsUrl] = useState<string | null>(null);
  const [member, setMember] = useState<MemberProfile | null>(null);
  const [isLinked, setIsLinked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);
  const [accessRevoked, setAccessRevoked] = useState<MemberAccessRevocation | null>(null);
  const [gymMaintenance, setGymMaintenance] = useState<GymMaintenance | null>(null);
  const [appBranding, setAppBranding] = useState<MobileAppBranding | null>(null);
  const [appBrandingResolved, setAppBrandingResolved] = useState(false);

  // #4636: which gym's app this is, read once and before any sign-in.
  useEffect(() => {
    let cancelled = false;
    loadMobileAppBranding().then((branding) => {
      if (cancelled) return;
      setAppBranding(branding);
      setAppBrandingResolved(true);
    });
    return () => { cancelled = true; };
  }, []);
  const [reloadKey, setReloadKey] = useState(0);
  const [memberModeEligible, setMemberModeEligible] = useState<boolean | null>(null);
  // #4328: the gym the app is on now, so a Member mode entry that answers after
  // a gym switch is not applied to the new gym.
  const currentGymId = useRef<string | null>(null);
  currentGymId.current = gymId;
  const [centers, setCenters] = useState<MemberCenter[]>([]);
  const [activeCenterId, setActiveCenterIdState] = useState<number | null>(null);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  // #1300: the identity (+ explicit reload) the current state was loaded for.
  // A re-run of the load for the *same* one is a background refresh and must not
  // blank the UI; only a different identity, or an explicit `reload()`, resets.
  const loadedFor = useRef<string | null>(null);

  // Effective identity headers: carries the impersonated member/staff id (if any) to every /me/* call.
  const buildHeaders = useCallback((token: string, resolvedGymId: string) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'x-gym-id': resolvedGymId };
    if (impersonateAs) headers['x-impersonate-as'] = impersonateAs;
    withMobileAppHeader(headers);
    return withMemberModeHeader(headers, memberMode);
  }, [impersonateAs, memberMode]);

  const loadCenters = useCallback(async (token: string, resolvedGymId: string) => {
    const centersRes = await fetch('/api/proxy/me/centers', {
      headers: buildHeaders(token, resolvedGymId),
    });
    if (!centersRes.ok) return;
    const data: MemberCenter[] = await centersRes.json();
    setCenters(data);
    const stored = typeof window !== 'undefined' ? localStorage.getItem(`activeCenterId:${resolvedGymId}`) : null;
    const storedId = stored ? Number(stored) : null;
    const fallback = data.find((c) => c.is_default)?.id ?? data[0]?.id ?? null;
    setActiveCenterIdState(storedId && data.find((c) => c.id === storedId) ? storedId : fallback);
  }, [buildHeaders]);

  const loadMemberData = useCallback(async (token: string, resolvedGymId: string, isCancelled?: () => boolean) => {
    const res = await fetch('/api/proxy/me/profile', {
      headers: buildHeaders(token, resolvedGymId),
    });
    if (res.status === 429 && !isCancelled?.()) setRateLimited(true);
    if (res.status === 403 && !isCancelled?.()) {
      const body = await res.json().catch(() => null);
      const revocation = readAccessRevocation(res.status, body);
      if (revocation) setAccessRevoked(revocation);
      // #4291: the linked member went away while in Member mode — back to Support.
      if (isMemberModeUnavailable(res.status, body)) setMemberModeActive(false);
    }
    if (res.status === 503 && !isCancelled?.()) {
      const maintenance = readGymMaintenance(res.status, await res.json().catch(() => null));
      if (maintenance) setGymMaintenance(maintenance);
    }
    if (isCancelled?.() || !res.ok) return false;
    setAccessRevoked(null);
    setGymMaintenance(null);
    setMember(await res.json());
    setIsLinked(true);

    await loadCenters(token, resolvedGymId);
    if (isCancelled?.()) return true;

    const notifRes = await fetch('/api/proxy/me/notifications/count', {
      headers: buildHeaders(token, resolvedGymId),
    });
    if (notifRes.ok) {
      const { unread } = await notifRes.json();
      setUnreadNotifications(unread ?? 0);
    }
    return true;
  }, [loadCenters, buildHeaders]);

  useEffect(() => {
    // Wait until sessionStorage impersonation state is known — otherwise a refresh
    // while impersonating fires /me/profile as a bare superadmin (role: admin → 403)
    // and Home's Next Booking / Membership widgets spin forever (#415).
    if (!impersonationReady) return;

    // #1300: Clerk reports `isSignedIn` undefined until it has loaded. Treating
    // that as "signed out" flipped `loading` to false, rendered the unlinked
    // state, and then flipped it back to true once the user arrived — a flash on
    // every cold start. Stay in the loading state until Clerk has answered.
    if (!isLoaded) return;

    if (!isSignedIn || !user) {
      loadedFor.current = null;
      setLoading(false);
      return;
    }

    const loadKey = `${user.id}|${impersonateAs ?? ''}|${memberMode ? 'member' : ''}|${reloadKey}`;
    const background = loadedFor.current === loadKey;
    loadedFor.current = loadKey;

    // Recompute the effective member context whenever impersonation starts, stops, or switches
    // target — otherwise Home stays permanently stuck on the previous identity's Loading state.
    let cancelled = false;
    if (!background) {
      setLoading(true);
      setLoadError(false);
      setRateLimited(false);
      setAccessRevoked(null);
      setIsLinked(false);
      setMember(null);
      setCenters([]);
      setActiveCenterIdState(null);
      setUnreadNotifications(0);
    }

    async function loadAll() {
      try {
        const token = await getToken();
        if (!token) {
          setLoading(false);
          return;
        }

        const authHeaders: Record<string, string> = { Authorization: `Bearer ${token}` };
        if (impersonateAs) authHeaders['x-impersonate-as'] = impersonateAs;
        // #4636: a gym's own app lists only its gym (the API narrows /me/gyms).
        await resolveMobileAppId();
        if (cancelled) return;
        withMobileAppHeader(authHeaders);

        // #341: load all accessible gyms, sorted alphabetically
        const gymsRes = await fetch('/api/proxy/me/gyms', { headers: authHeaders });
        if (cancelled) return;
        if (!gymsRes.ok) {
          // A 5xx is the gym being unreachable; a 401/403 is an answer about who
          // the caller is, and the app has screens for that already (#1073).
          if (gymsRes.status >= 500) setLoadError(true);
          if (gymsRes.status === 429) setRateLimited(true);
          setLoading(false);
          return;
        }
        const gymList: GymOption[] = await gymsRes.json();
        if (cancelled) return;
        setGyms(gymList);

        if (gymList.length === 0) {
          setLoading(false);
          return;
        }

        // Prefer the impersonated member's gym, then last saved choice, then first.
        const savedId = typeof window !== 'undefined' ? localStorage.getItem(ACTIVE_GYM_KEY) : null;
        const preferredId = impersonationSession?.gymId ?? savedId;
        const defaultGym = gymList.find((g) => g.id === preferredId) ?? gymList[0];

        setGymId(defaultGym.id);
        setGymName(defaultGym.name);
        setTheme(defaultGym.theme ?? null);
        setMembersAppFeatures(defaultGym.members_app_features ?? null);
        setTermsConditionsUrl(paymentTermsUrl(defaultGym.terms_conditions_url));

        // Bare superadmins have no member identity — /me/profile is requireRole('member')
        // and returns 403. Skip it until they impersonate a member or enter
        // Member mode (#4291).
        if (!supportMode) {
          await loadMemberData(token, defaultGym.id, () => cancelled);
        }
      } catch {
        // A thrown `fetch` is the network, not a status: the API is not
        // reachable from the WebView at all (#1073).
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadAll();
    return () => {
      cancelled = true;
    };
  }, [impersonationReady, isLoaded, isSignedIn, user?.id, impersonateAs, impersonationSession?.gymId, isSuperadmin, memberMode, supportMode, reloadKey]);

  // #2681: a request refused as revoked while the app is open replaces the app
  // with the revoked-access screen at once, not on the next full load.
  useEffect(() => {
    function onRevoked(event: Event) {
      const detail = (event as CustomEvent<MemberAccessRevocation>).detail;
      if (detail) setAccessRevoked(detail);
    }
    window.addEventListener(MEMBER_ACCESS_REVOKED_EVENT, onRevoked);
    return () => window.removeEventListener(MEMBER_ACCESS_REVOKED_EVENT, onRevoked);
  }, []);

  // #3614: the gym was put in Maintenance while the app is open.
  useEffect(() => {
    function onMaintenance(event: Event) {
      const detail = (event as CustomEvent<GymMaintenance>).detail;
      if (detail) setGymMaintenance(detail);
    }
    window.addEventListener(GYM_MAINTENANCE_EVENT, onMaintenance);
    return () => window.removeEventListener(GYM_MAINTENANCE_EVENT, onMaintenance);
  }, []);

  /** #1073: retry the load itself rather than reloading the WebView, so the
   * member keeps their session and the app does not pay the slow first load
   * again. */
  const reload = useCallback(() => {
    setLoadError(false);
    setRateLimited(false);
    setReloadKey((key) => key + 1);
  }, []);

  const switchGym = useCallback(async (id: string) => {
    const gym = gyms.find((g) => g.id === id);
    if (!gym) return;

    setGymId(gym.id);
    setGymName(gym.name);
    setTheme(gym.theme ?? null);
    setMembersAppFeatures(gym.members_app_features ?? null);
    setTermsConditionsUrl(paymentTermsUrl(gym.terms_conditions_url));
    setCenters([]);
    setActiveCenterIdState(null);
    setMember(null);
    setIsLinked(false);

    if (typeof window !== 'undefined') localStorage.setItem(ACTIVE_GYM_KEY, id);

    // #4291: Member mode is the current gym's; another gym starts in Support
    // Mode (the load re-runs for the new identity and picks the saved gym).
    if (memberMode) {
      setMemberModeActive(false);
      return;
    }

    const token = await getToken();
    if (token && !supportMode) await loadMemberData(token, id);
  }, [gyms, getToken, loadMemberData, memberMode, supportMode]);

  // #4328: re-evaluated for every gym and every reload while in Support Mode;
  // reset to "unknown" first, so a previous gym's answer never enables the button.
  useEffect(() => {
    setMemberModeEligible(null);
    if (!supportMode || !gymId || !isLoaded || !isSignedIn) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await getToken();
        if (!token || cancelled) return;
        const res = await fetch('/api/proxy/me/member-mode/eligibility', {
          headers: { Authorization: `Bearer ${token}`, 'x-gym-id': gymId },
        });
        const body = await res.json().catch(() => null);
        if (!cancelled) setMemberModeEligible(readMemberModeEligibility(res.status, body));
      } catch {
        if (!cancelled) setMemberModeEligible(null);
      }
    })();
    return () => { cancelled = true; };
  }, [supportMode, gymId, isLoaded, isSignedIn, getToken, reloadKey]);

  const enterMemberMode = useCallback(async (): Promise<EnterMemberModeOutcome> => {
    if (!isSuperadmin || impersonateAs || !gymId) return 'error';
    const requestedGymId = gymId;
    try {
      const token = await getToken();
      if (!token) return 'error';
      const res = await fetch('/api/proxy/me/profile', {
        headers: withMemberModeHeader({ Authorization: `Bearer ${token}`, 'x-gym-id': requestedGymId }, true),
      });
      const body = await res.json().catch(() => null);
      const outcome = enterMemberModeOutcome(res.status, body);
      if (outcome !== 'entered') return outcome;
      // The answer is about the gym it was asked for; a switch in between enters nothing.
      if (currentGymId.current !== requestedGymId) return 'error';
      setMemberModeActive(true);
      return outcome;
    } catch {
      return 'error';
    }
  }, [isSuperadmin, impersonateAs, gymId, getToken]);

  const exitMemberMode = useCallback(() => setMemberModeActive(false), []);

  const fetchUnreadCount = useCallback(async () => {
    if (!gymId) return;
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch('/api/proxy/me/notifications/count', {
        headers: buildHeaders(token, gymId),
      });
      if (res.ok) {
        const { unread } = await res.json();
        setUnreadNotifications(unread ?? 0);
      }
    } catch {}
  }, [gymId, getToken, buildHeaders]);

  // #3805: the bell's badge follows alerts that arrive while the app is open.
  // A native shell is also told by the push listener (NativeShell); a browser
  // has no push, so the cheap count is re-read every minute while the page is
  // visible and at once when it becomes visible again. Nothing polls in a
  // hidden tab or before the member is linked.
  useEffect(() => {
    if (!isLinked || !gymId || typeof document === 'undefined') return;
    const visible = () => document.visibilityState === 'visible';
    const timer = setInterval(() => { if (visible()) void fetchUnreadCount(); }, UNREAD_COUNT_POLL_MS);
    const onVisible = () => { if (visible()) void fetchUnreadCount(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [isLinked, gymId, fetchUnreadCount]);

  function setActiveCenterId(id: number) {
    setActiveCenterIdState(id);
    if (gymId) localStorage.setItem(`activeCenterId:${gymId}`, String(id));
  }

  return (
    <AppContext.Provider value={{ gymId, gymName, gyms, switchGym, member, updateMember: setMember, isLinked, loading, loadError, rateLimited, reload, accessRevoked, gymMaintenance, appBranding, appBrandingResolved, centers, activeCenterId, setActiveCenterId, theme, membersAppFeatures, termsConditionsUrl, isSuperadmin, supportMode, memberMode, enterMemberMode, memberModeEligible, exitMemberMode, unreadNotifications, refreshUnreadCount: fetchUnreadCount }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  return useContext(AppContext);
}
