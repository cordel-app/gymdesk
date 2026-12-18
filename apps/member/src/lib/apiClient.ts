import { useCallback, useRef } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useLocale } from 'next-intl';
import { useApp } from '@/context/AppContext';
import { MEMBER_ACCESS_REVOKED_EVENT, readAccessRevocation } from '@/lib/memberAccessRevoked';
import { GYM_MAINTENANCE_EVENT, readGymMaintenance } from '@/lib/gymMaintenance';
import { trackRequest } from '@/lib/requestActivity';
import { withMemberModeHeader } from '@/lib/memberMode';
import { withMobileAppHeader } from '@/lib/mobileAppIdentity';

const IMPERSONATION_KEY = 'impersonation_session';

/**
 * `apiFetch` and `uploadFetch` are **referentially stable**: their identity
 * changes only when the tenant headers they send change (gym, center, locale).
 *
 * Pages hand `apiFetch` to hook dependency lists and to FullCalendar's `events`
 * source. A function recreated on every render made each of those re-run on every
 * render: the Calendar re-requested `/me/schedule` on any re-render (168 requests
 * in two seconds were seen against the API), and the Goals page re-ran its load
 * effect the same way. The token function is read through a ref for the same
 * reason — Clerk does not promise its identity.
 */
export function useApiClient() {
  const { getToken } = useAuth();
  const locale = useLocale();
  const { gymId, activeCenterId } = useApp();

  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  const apiFetch = useCallback(async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
    const token = await getTokenRef.current();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (gymId) headers['x-gym-id'] = gymId;
    if (activeCenterId) headers['x-center-id'] = String(activeCenterId);
    // Tells the API which language to resolve DB-stored translated content in
    // (#643) — UI labels come from the locale files, data does not.
    if (locale) headers['x-locale'] = locale;

    // Forward impersonation header when a session is active
    try {
      const stored = typeof window !== 'undefined' ? sessionStorage.getItem(IMPERSONATION_KEY) : null;
      if (stored) {
        const session = JSON.parse(stored);
        if (session?.effectiveUserId) headers['x-impersonate-as'] = session.effectiveUserId;
      }
    } catch {}
    // #4291: a superadmin in Member mode acts as their own linked member.
    withMemberModeHeader(headers);
    // #4636: a gym's own app names itself, so the API keeps it on its gym.
    withMobileAppHeader(headers);

    // #2683: counted so pull-to-refresh knows when the page's reads settled.
    const res = await trackRequest(() => fetch(`/api/proxy${path}`, { ...options, headers }));

    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      // #2681: the member's access was revoked while the app is open.
      const revocation = readAccessRevocation(res.status, body);
      if (revocation && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(MEMBER_ACCESS_REVOKED_EVENT, { detail: revocation }));
      }
      // #3614: the gym was put in Maintenance while the app is open.
      const maintenance = readGymMaintenance(res.status, body);
      if (maintenance && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(GYM_MAINTENANCE_EVENT, { detail: maintenance }));
      }
      // `code` and the rest of the body travel with the message (#1189 stage 4):
      // a refusal such as `professional_service_required` names what would
      // unlock the action, and a caller that wants it reads it off the error.
      throw Object.assign(new Error(body.error ?? `Request failed: ${res.status}`), {
        status: res.status,
        code: typeof body.code === 'string' ? body.code : undefined,
        body,
      });
    }

    if (res.status === 204) return undefined as T;
    return res.json();
  }, [gymId, activeCenterId, locale]);

  /**
   * #1375: a raw-bytes upload — the file's own `Content-Type`, the same tenant,
   * locale and impersonation headers as `apiFetch`, and never a JSON content
   * type. The admin's `uploadFetch` one app over; a hand-rolled `fetch` here
   * would reach the API with no gym and answer a bare 401 (#824's lesson).
   */
  const uploadFetch = useCallback(async function uploadFetch<T>(path: string, file: Blob): Promise<T> {
    const token = await getTokenRef.current();
    const headers: Record<string, string> = { 'Content-Type': file.type };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (gymId) headers['x-gym-id'] = gymId;
    if (activeCenterId) headers['x-center-id'] = String(activeCenterId);
    if (locale) headers['x-locale'] = locale;
    try {
      const stored = typeof window !== 'undefined' ? sessionStorage.getItem(IMPERSONATION_KEY) : null;
      if (stored) {
        const session = JSON.parse(stored);
        if (session?.effectiveUserId) headers['x-impersonate-as'] = session.effectiveUserId;
      }
    } catch {}
    // #4291: a superadmin in Member mode acts as their own linked member.
    withMemberModeHeader(headers);
    // #4636: a gym's own app names itself, so the API keeps it on its gym.
    withMobileAppHeader(headers);

    const res = await trackRequest(() => fetch(`/api/proxy${path}`, { method: 'POST', headers, body: file }));
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw Object.assign(new Error(body.error ?? `Request failed: ${res.status}`), { status: res.status, body });
    }
    if (res.status === 204) return undefined as T;
    return res.json();
  }, [gymId, activeCenterId, locale]);

  /**
   * #3242: a stored file (a receipt or invoice PDF) as a Blob, with the same
   * tenant, locale and impersonation headers as `apiFetch`. The Payments
   * documents used a hand-rolled `fetch` that sent no `x-gym-id`, so the API
   * could not resolve the member and every download failed (#824's lesson).
   */
  const downloadFetch = useCallback(async function downloadFetch(path: string): Promise<Blob> {
    const token = await getTokenRef.current();
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (gymId) headers['x-gym-id'] = gymId;
    if (activeCenterId) headers['x-center-id'] = String(activeCenterId);
    if (locale) headers['x-locale'] = locale;
    try {
      const stored = typeof window !== 'undefined' ? sessionStorage.getItem(IMPERSONATION_KEY) : null;
      if (stored) {
        const session = JSON.parse(stored);
        if (session?.effectiveUserId) headers['x-impersonate-as'] = session.effectiveUserId;
      }
    } catch {}
    // #4291: a superadmin in Member mode acts as their own linked member.
    withMemberModeHeader(headers);
    // #4636: a gym's own app names itself, so the API keeps it on its gym.
    withMobileAppHeader(headers);

    const res = await trackRequest(() => fetch(`/api/proxy${path}`, { headers }));
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw Object.assign(new Error(body.error ?? `Request failed: ${res.status}`), { status: res.status, body });
    }
    return res.blob();
  }, [gymId, activeCenterId, locale]);

  return { apiFetch, uploadFetch, downloadFetch };
}
