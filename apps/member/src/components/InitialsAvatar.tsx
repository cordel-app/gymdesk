'use client';

import type { CSSProperties } from 'react';
import { memberTheme } from '@/lib/memberChrome';
import { avatarInitials } from '@/lib/memberPlanCatalogue';

/**
 * #4200 — the picture an optional Product or a Promotion shows when it has none:
 * up to two initials of its name (`avatarInitials()`) on the theme's neutral
 * separator colour, at the size and shape of the image it stands in for, so a
 * row aligns the same with or without a picture. Never an empty circle.
 */
export function InitialsAvatar({ name, size, round = true }: { name: string; size: number; round?: boolean }) {
  const style: CSSProperties = {
    width: size, height: size, flexShrink: 0, borderRadius: round ? '50%' : 10,
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    background: memberTheme.separator, color: memberTheme.textSecondary,
    fontSize: Math.max(11, Math.round(size * 0.36)), fontWeight: 600, letterSpacing: 0.3,
    userSelect: 'none', lineHeight: 1,
  };
  return <span style={style} aria-hidden="true" data-initials-avatar>{avatarInitials(name)}</span>;
}
