'use client';

import { useEffect, useRef } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useApp } from '@/context/AppContext';
import { withMemberModeHeader } from '@/lib/memberMode';
import { withMobileAppHeader } from '@/lib/mobileAppIdentity';
import { newConnectionId, presencePath, startPresence } from '@/lib/presence';

/**
 * #4874: keeps this tab counted as connected to the gym it has open. Renders nothing.
 *
 * It calls `fetch` itself rather than `apiFetch`: the last request goes out while the page is
 * closing or just after signing out, when there is no time, or no session, to ask Clerk for a
 * token, so it reuses the one the last heartbeat was sent with. If that has expired the API
 * refuses it and the connection simply stops counting on its own.
 */
export function PresenceHeartbeat() {
  const { getToken, isSignedIn } = useAuth();
  const { gymId } = useApp();
  const { session, ready } = useImpersonation();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  // An impersonated session is not the person it acts as.
  const connectedGymId = isSignedIn && ready && !session ? gymId : null;

  useEffect(() => {
    if (!connectedGymId) return;
    const url = `/api/proxy${presencePath(newConnectionId())}`;
    let token: string | null = null;
    let ended = false;
    const send = (method: 'PUT' | 'DELETE') => fetch(url, {
      method,
      keepalive: true,
      headers: withMobileAppHeader(withMemberModeHeader({ Authorization: `Bearer ${token}`, 'x-gym-id': connectedGymId })),
    });
    const stop = startPresence(
      async () => {
        token = await getTokenRef.current();
        // The gym changed or the user left while Clerk was answering.
        if (token && !ended) await send('PUT');
      },
      () => { if (token) void send('DELETE').catch(() => undefined); },
    );
    return () => { ended = true; stop(); };
  }, [connectedGymId]);

  return null;
}
