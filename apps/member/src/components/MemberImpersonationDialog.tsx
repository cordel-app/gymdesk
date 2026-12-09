'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { useUser } from '@clerk/nextjs';
import { useAuth } from '@clerk/nextjs';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useApp } from '@/context/AppContext';
import { memberTheme } from '@/lib/memberChrome';
import { InlineStyle } from './InlineStyle';

/**
 * #4184 — every piece of text in this dialog takes a Members App text colour
 * explicitly: the panel sets Text 1 (`memberTheme.text`, `--gd-text`) for what
 * inherits it, and a `<button>`, which does not inherit `color` from its parent,
 * names it again. A placeholder can only be coloured from a stylesheet, so the
 * search field carries this class and the rule reads Text 3 (`textMuted`).
 */
const SEARCH_INPUT_CLASS = 'gd-impersonation-search';
const SEARCH_PLACEHOLDER_CSS = `.${SEARCH_INPUT_CLASS}::placeholder { color: ${memberTheme.textMuted}; opacity: 1; }`;

interface Target {
  id: string;
  name: string;
  type: 'member' | 'staff';
  role: string;
  gymId: string;
}

interface Props {
  onClose: () => void;
}

export function MemberImpersonationDialog({ onClose }: Props) {
  const t = useTranslations('impersonation');
  const { getToken } = useAuth();
  // `getToken`'s identity is not stable across Clerk token refreshes. As a hook
  // dependency it relaunches the load each time, and each load asks Clerk for
  // a token again, which spends the API's request budget in a loop. Held in a
  // ref, the load runs for what it depends on and nothing else.
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const { gymId } = useApp();
  const { startImpersonation } = useImpersonation();
  const { user } = useUser();

  const [query, setQuery] = useState('');
  const [targets, setTargets] = useState<Target[]>([]);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);

  const search = useCallback(async (q: string) => {
    if (!gymId) return;
    setLoading(true);
    setSearchFailed(false);
    try {
      const token = await getTokenRef.current();
      const res = await fetch(
        `/api/proxy/platform/impersonation/targets?q=${encodeURIComponent(q)}&gym_id=${gymId}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!res.ok) throw new Error();
      const all: Target[] = await res.json();
      // The member app can only assume a member identity — impersonating staff
      // leaves /me/profile on requireRole('member') and 403s (#415).
      setTargets(all.filter((t) => t.type === 'member'));
    } catch {
      // A failed request is not "no members": say so, or an expired session or an
      // unreachable API reads as a gym with nobody in it.
      setTargets([]);
      setSearchFailed(true);
    } finally {
      setLoading(false);
    }
  }, [gymId]);

  useEffect(() => {
    const timer = setTimeout(() => search(query), 300);
    return () => clearTimeout(timer);
  }, [query, search]);

  useEffect(() => { search(''); }, [search]);

  async function handleImpersonate(target: Target) {
    if (starting) return;
    setStarting(target.id);
    setError(null);
    try {
      const token = await getToken();
      const res = await fetch(`/api/proxy/platform/impersonation/${encodeURIComponent(target.id)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
          ...(gymId ? { 'x-gym-id': gymId } : {}) },
        body: JSON.stringify({ targetType: target.type }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? t('error_start'));
      }
      const data = await res.json();
      startImpersonation({
        effectiveUserId: data.id,
        effectiveName: data.name,
        effectiveRole: data.role,
        gymId: data.gym_id,
        gymIds: data.gymIds,
        authenticatorName: user?.fullName ?? user?.primaryEmailAddress?.emailAddress ?? 'Admin',
        startedAt: Date.now(),
      });
      onClose();
    } catch (err: any) {
      setError(err.message ?? t('error_start'));
    } finally {
      setStarting(null);
    }
  }

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
        zIndex: 200, display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        paddingTop: 60,
      }}
    >
      <div style={{
        background: memberTheme.modalSurface, color: memberTheme.text, borderRadius: 8,
        width: 'calc(100% - 32px)', maxWidth: 480,
        boxShadow: '0 8px 32px rgba(0,0,0,0.2)', overflow: 'hidden',
      }}>
        <div style={{ padding: '14px 16px', borderBottom: `1px solid ${memberTheme.separator}` }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: memberTheme.text }}>{t('dialog_title')}</h2>
        </div>

        <div style={{ padding: '10px 16px', borderBottom: `1px solid ${memberTheme.separator}` }}>
          <InlineStyle css={SEARCH_PLACEHOLDER_CSS} />
          <input
            className={SEARCH_INPUT_CLASS}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('search_placeholder')}
            style={{
              width: '100%', boxSizing: 'border-box', padding: '8px 12px',
              border: `1px solid ${memberTheme.inputBorder}`, background: memberTheme.inputBackground, color: memberTheme.text, borderRadius: 6, fontSize: 14, outline: 'none',
            }}
          />
        </div>

        {error && (
          <div style={{ padding: '8px 16px', color: memberTheme.statusError, fontSize: 13 }}>{error}</div>
        )}

        <div style={{ maxHeight: 320, overflowY: 'auto' }}>
          {loading && (
            <div style={{ padding: '14px 16px', color: memberTheme.textMuted, fontSize: 14 }}>{t('searching')}</div>
          )}
          {!loading && targets.length === 0 && (
            <div style={{ padding: '14px 16px', color: searchFailed ? memberTheme.statusError : memberTheme.textMuted, fontSize: 14 }}>
              {searchFailed ? t('error_search') : t('search_empty')}
            </div>
          )}
          {targets.map((c) => (
            <button
              key={c.id}
              onClick={() => handleImpersonate(c)}
              disabled={!!starting}
              style={{
                display: 'flex', alignItems: 'center', gap: 10,
                width: '100%', padding: '10px 16px', border: 'none',
                background: 'none', cursor: 'pointer', textAlign: 'left', color: memberTheme.text,
                borderBottom: `1px solid ${memberTheme.separator}`,
                opacity: starting && starting !== c.id ? 0.5 : 1,
              }}
            >
              <div style={{
                width: 32, height: 32, borderRadius: '50%', flexShrink: 0,
                background: `color-mix(in srgb, ${c.type === 'member' ? memberTheme.statusInfo : memberTheme.statusSuccess} 15%, ${memberTheme.surface})`,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 13, fontWeight: 700,
                color: c.type === 'member' ? memberTheme.statusInfo : memberTheme.statusSuccess,
              }}>
                {c.name.charAt(0).toUpperCase()}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 14, color: memberTheme.text }}>{c.name}</div>
                <div style={{ fontSize: 12, color: memberTheme.textMuted, marginTop: 2 }}>
                  {c.type === 'member' ? t('type_member') : `${t('type_staff')} · ${c.role}`}
                </div>
              </div>
            </button>
          ))}
        </div>

        <div style={{ padding: '10px 16px', display: 'flex', justifyContent: 'flex-end' }}>
          <button
            onClick={onClose}
            style={{
              padding: '7px 14px', border: `1px solid ${memberTheme.cardBorderColor}`,
              borderRadius: 6, background: 'none', cursor: 'pointer', fontSize: 14,
              color: memberTheme.text,
            }}
          >
            {t('cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
