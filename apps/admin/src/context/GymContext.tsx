'use client';

import { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef, ReactNode } from 'react';
import { useAuth, useUser } from '@clerk/nextjs';
import { useTranslations } from 'next-intl';
import { useToast } from '@/components/Toast';
import { AppRole } from '@/config/permissions';
import { useImpersonation, readStoredImpersonationSession } from '@/context/ImpersonationContext';
import { GYM_MAINTENANCE_EVENT } from '@/lib/gymMaintenance';

export interface GymTheme {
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
  tokens: Record<string, any> | null;
}

export interface GymOption {
  id: string;
  name: string;
  slug: string;
  /** The primary role (`gym_memberships.role`). */
  role: AppRole;
  /**
   * #4060: every role the user holds in this gym through their staff profiles
   * (primary first). Permission checks take it through `gymRoles()`.
   */
  roles?: AppRole[];
  theme: GymTheme | null;
  // #417: platform-wide R2 config + per-gym init state, used to gate image uploads.
  storage_configured: boolean;
  storage_folder_prefix: string | null;
  // #3614: `maintenance` blocks the app; the end is a UTC instant shown on the screen.
  status?: string;
  maintenance_until?: string | null;
  // #1246: the gym's own date and time settings, read by the maintenance screen.
  time_zone?: string;
  date_format?: string;
  time_format?: string;
  // #4787: which Members a trainer or nutritionist sees; `assigned` shows #4840's two tabs.
  staff_member_access?: 'all' | 'assigned';
}

interface GymContextValue {
  gyms: GymOption[];
  activeGymId: string | null;
  activeGym: GymOption | null;
  setActiveGymId: (id: string) => void;
  loading: boolean;
  /** #4108: the list was read successfully at least once (an empty one included). */
  loaded: boolean;
  /**
   * The user acts as a superadmin: false while they impersonate someone, so a
   * page shows and offers what the impersonated person has.
   */
  isSuperadmin: boolean;
  refreshGyms: () => Promise<void>;
  /**
   * #4840: puts what a save answered on the gym the app holds, so what follows
   * from it does not wait for a second read, which can fail.
   */
  patchGym: (id: string, patch: Partial<GymOption>) => void;
}

const GymContext = createContext<GymContextValue>({
  gyms: [],
  activeGymId: null,
  activeGym: null,
  setActiveGymId: () => {},
  loading: true,
  loaded: false,
  isSuperadmin: false,
  refreshGyms: async () => {},
  patchGym: () => {},
});

export function GymProvider({ children }: { children: ReactNode }) {
  const { getToken, isSignedIn } = useAuth();
  const { user } = useUser();
  const { toast } = useToast();
  const t = useTranslations('common');
  // `getToken`'s identity is not stable across Clerk token refreshes. As a hook
  // dependency it relaunches the load each time, and each load asks Clerk for
  // a token again, which spends the API's request budget in a loop. Held in a
  // ref, the load runs for what it depends on and nothing else.
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  // `toast` and `t` are only used to report a failure, so they follow the same rule.
  const reportRef = useRef({ toast, t });
  reportRef.current = { toast, t };
  // The signed-in account itself; the gyms are always read as that account.
  const isSuperadminAccount = user?.publicMetadata?.platform_role === 'superadmin';
  const { session: impersonationSession, ready: impersonationReady, impersonatedUserId } = useImpersonation();
  const isSuperadmin = isSuperadminAccount && !impersonatedUserId;

  const [gyms, setGyms] = useState<GymOption[]>([]);
  const [activeGymId, setActiveGymIdState] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const linkAttempted = useRef(false);
  // Counts `patchGym` calls: a read that started before one answers older values.
  const patches = useRef(0);

  const loadGyms = useCallback(async ({ background = false }: { background?: boolean } = {}) => {
    if (!isSignedIn || !user) return;
    const patchesAtStart = patches.current;
    try {
      const token = await getTokenRef.current();
      const endpoint = isSuperadminAccount ? '/api/proxy/platform/gyms' : '/api/proxy/gyms';
      const fetchGyms = async () => {
        const res = await fetch(endpoint, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error('Failed to load gyms');
        return res.json();
      };

      let data = await fetchGyms();

      // Freshly-invited team member: their gym_memberships row is still a
      // pending 'invited' placeholder, so they show zero gyms. Materialize it
      // from the Clerk invitation metadata (once), then reload.
      if (!isSuperadminAccount && Array.isArray(data) && data.length === 0 && !linkAttempted.current) {
        linkAttempted.current = true;
        try {
          await fetch('/api/proxy/staff/link', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          });
          data = await fetchGyms();
        } catch {
          // No pending invitation — leave gyms empty; home page routes to /no-gym.
        }
      }

      // Platform endpoint returns gyms without role — add synthetic 'admin' for superadmin
      const gymsWithRole: GymOption[] = isSuperadminAccount
        ? data.map((g: Omit<GymOption, 'role'>) => ({ ...g, role: 'admin' as const, roles: ['admin' as const] }))
        : data;

      if (patches.current !== patchesAtStart) return;
      // Same content keeps the same objects, so a re-read makes no page load again.
      setGyms((prev) => (JSON.stringify(prev) === JSON.stringify(gymsWithRole) ? prev : gymsWithRole));
      setLoaded(true);

      // Only pick an initial selection on the FIRST load; refreshGyms after an
      // edit shouldn't jump the user to a different gym.
      setActiveGymIdState((prev) => {
        if (prev && gymsWithRole.find((g) => g.id === prev)) return prev;
        const stored = typeof window !== 'undefined' ? localStorage.getItem('activeGymId') : null;
        return (stored && gymsWithRole.find((g) => g.id === stored) ? stored : gymsWithRole[0]?.id) ?? null;
      });
    } catch (err: any) {
      if (background) return;
      const { toast: report, t: translate } = reportRef.current;
      report(err.message ?? translate('error_load_gyms'));
    } finally {
      setLoading(false);
    }
  }, [isSignedIn, user?.id, isSuperadminAccount]);

  useEffect(() => { loadGyms(); }, [loadGyms]);

  // #3614: a request refused for maintenance re-reads the gyms, so the row's
  // status (which the shell draws the maintenance screen from) catches up.
  useEffect(() => {
    const onMaintenance = () => { loadGyms(); };
    window.addEventListener(GYM_MAINTENANCE_EVENT, onMaintenance);
    return () => window.removeEventListener(GYM_MAINTENANCE_EVENT, onMaintenance);
  }, [loadGyms]);

  // #4840: a gym setting changed by someone else, or in another window, reaches this
  // one when the person comes back to it, as the feature flags do.
  useEffect(() => {
    const onVisible = () => { if (!document.hidden) loadGyms({ background: true }); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [loadGyms]);

  const refreshGyms = useCallback(() => loadGyms(), [loadGyms]);

  const patchGym = useCallback((id: string, patch: Partial<GymOption>) => {
    patches.current += 1;
    setGyms((prev) => prev.map((g) => (g.id === id ? { ...g, ...patch } : g)));
  }, []);

  function setActiveGymId(id: string) {
    setActiveGymIdState(id);
    localStorage.setItem('activeGymId', id);
  }

  // When a superadmin is impersonating, filter gyms to the impersonated user's
  // accessible gyms and expose the effective user's role for nav gating.
  // Derived from ImpersonationContext so starting/stopping a session re-renders
  // this provider (#596 — it used to read sessionStorage during render, which
  // nothing re-triggered: GymProvider gets `children` as a stable prop, so the
  // parent's setSession never reached it and the previous role's buttons stayed
  // on screen until a reload). Before the context has rehydrated, fall back to the
  // synchronous storage read so a reload mid-impersonation never flashes the
  // superadmin's own role.
  const { visibleGyms, rawActiveGym, activeGym } = useMemo(() => {
    const session = impersonationReady ? impersonationSession : readStoredImpersonationSession();
    if (session?.gymIds?.length) {
      const filtered = gyms.filter((g) => session.gymIds.includes(g.id));
      const raw = filtered.find((g) => g.id === activeGymId) ?? filtered[0] ?? null;
      const effective = raw && session.effectiveRole
        ? {
            ...raw,
            role: session.effectiveRole as GymOption['role'],
            roles: (session.effectiveRoles?.length ? session.effectiveRoles : [session.effectiveRole]) as AppRole[],
          }
        : raw;
      return { visibleGyms: filtered, rawActiveGym: raw, activeGym: effective };
    }
    const raw = gyms.find((g) => g.id === activeGymId) ?? null;
    return { visibleGyms: gyms, rawActiveGym: raw, activeGym: raw };
  }, [gyms, activeGymId, impersonationSession, impersonationReady]);

  return (
    <GymContext.Provider value={{ gyms: visibleGyms, activeGymId: rawActiveGym?.id ?? activeGymId, activeGym, setActiveGymId, loading, loaded, isSuperadmin, refreshGyms, patchGym }}>
      {children}
    </GymContext.Provider>
  );
}

export function useGym() {
  return useContext(GymContext);
}
