'use client';

// #3926 — the member's entitled locations, read once per mount for the
// Calendar's and My Bookings' location filter. `null` until read and when the
// read fails: the pages then send "every location" and the API bounds it.
import { useEffect, useState } from 'react';
import { useApiClient } from '@/lib/apiClient';
import type { MemberLocations } from '@/lib/memberLocationFilter';

export function useMemberLocations(enabled = true): MemberLocations | null {
  const { apiFetch } = useApiClient();
  const [locations, setLocations] = useState<MemberLocations | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    apiFetch<MemberLocations>('/me/locations')
      .then((r) => { if (!cancelled) setLocations(r); })
      .catch(() => { if (!cancelled) setLocations(null); });
    return () => { cancelled = true; };
  }, [enabled]);
  return locations;
}
