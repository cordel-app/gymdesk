'use client';

import { useTranslations } from 'next-intl';
import React from 'react';
import { ADVANCED_ATTRIBUTES, DEFAULT_ADVANCED, DEFAULT_TOKENS, resolveAdvancedValue, type ThemeTokens } from '@/lib/themeTokens';
import { inputControlColors } from './formChrome';

interface Props {
  advanced: Record<string, string | number | boolean | null>;
  onChange: (next: Record<string, string | number | boolean | null>) => void;
  namespace: string; // 'gym_themes' or 'themes'
  group: string; // one of COLOR_GROUPS' groupKey values — renders only this group's attributes
  // #678 — a theme that cannot be edited on this screen (a Base Theme seen from
  // a gym) still lists its attributes; the controls are disabled and the
  // restore-to-inherited action is not offered.
  readOnly?: boolean;
  /**
   * #4028 — the theme's colours, so a colour attribute that follows one of them
   * (ADVANCED_COLOR_SOURCES) shows the colour actually in effect while unset.
   */
  colors?: ThemeTokens['colors'];
}

const SOURCE_BADGE: React.CSSProperties = {
  fontSize: 11, padding: '2px 8px', borderRadius: 12, fontWeight: 600,
};

// Renders the fine-grained attributes for one theme editor section (e.g. Header, Buttons),
// inline below that section's color pickers — see #489 stage 2, which retired the standalone
// "Advanced" section in favor of grouping every attribute with its component.
export function ThemeAdvancedSection({ advanced, onChange, namespace, group, readOnly, colors }: Props) {
  const t = useTranslations(namespace as any);

  function getValue(key: string): string | number | boolean {
    const v = advanced[key];
    if (v !== null && v !== undefined) return v;
    return inheritedValue(key);
  }

  /** What an unset attribute resolves to — the same rule applyTokens() writes. */
  function inheritedValue(key: string): string | number | boolean {
    const attr = ADVANCED_ATTRIBUTES.find((a) => a.key === key);
    if (attr?.type === 'color') {
      return resolveAdvancedValue({ ...DEFAULT_TOKENS, colors: colors ?? DEFAULT_TOKENS.colors, advanced: {} }, key);
    }
    return DEFAULT_ADVANCED[key];
  }

  function isCustom(key: string): boolean {
    return advanced[key] !== null && advanced[key] !== undefined;
  }

  function set(key: string, value: string | number | boolean) {
    onChange({ ...advanced, [key]: value });
  }

  function restore(key: string) {
    const next = { ...advanced };
    delete next[key];
    onChange(next);
  }

  const attrs = ADVANCED_ATTRIBUTES.filter((a) => a.group === group);
  if (attrs.length === 0) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {attrs.map((attr, i) => {
        const custom = isCustom(attr.key);
        const value = getValue(attr.key);
        const inherited = inheritedValue(attr.key);
        // #4028 — the first attribute of a sub-group opens it with its own heading.
        const opensSubgroup = attr.subgroup !== undefined && attrs[i - 1]?.subgroup !== attr.subgroup;
        return (
          <React.Fragment key={attr.key}>
          {opensSubgroup && (
            <div style={{ marginTop: 10, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--gd-section-heading-text, #888888)' }}>
              {t(`adv_subgroup_${attr.subgroup}` as any)}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid #f0f0f0' }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 2 }}>{t(attr.labelKey as any)}</div>
              {!custom && attr.type !== 'color' && (
                <div style={{ fontSize: 11, color: '#aaa' }}>{String(inherited) === '' ? t('adv_value_inherited' as any) : String(inherited)}</div>
              )}
            </div>

            <span style={{ ...SOURCE_BADGE, background: custom ? '#e8f0fe' : '#f0f0f0', color: custom ? '#1a56db' : '#666' }}>
              {custom ? t('adv_badge_custom' as any) : t('adv_badge_inherited' as any)}
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {attr.type === 'boolean' ? (
                <input
                  type="checkbox"
                  checked={Boolean(value)}
                  disabled={readOnly}
                  onChange={(e) => set(attr.key, e.target.checked)}
                  style={{ width: 16, height: 16, cursor: readOnly ? 'default' : 'pointer' }}
                />
              ) : attr.type === 'select' ? (
                <select
                  value={String(value)}
                  disabled={readOnly}
                  onChange={(e) => set(attr.key, e.target.value)}
                  style={{ ...inputControlColors, padding: '4px 8px', fontSize: 13 }}
                >
                  {attr.options!.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : attr.type === 'color' ? (
                <input
                  type="color"
                  value={String(value)}
                  disabled={readOnly}
                  onChange={(e) => set(attr.key, e.target.value)}
                  style={{ width: 40, height: 30, border: '1px solid #ddd', borderRadius: 4, cursor: readOnly ? 'default' : 'pointer', padding: 2 }}
                />
              ) : (
                <input
                  type="text"
                  value={String(value)}
                  disabled={readOnly}
                  onChange={(e) => set(attr.key, e.target.value)}
                  style={{ width: 110, padding: '4px 8px', borderRadius: 4, border: '1px solid #ddd', fontSize: 13 }}
                />
              )}
              {custom && !readOnly && (
                <button
                  type="button"
                  onClick={() => restore(attr.key)}
                  title={t('adv_restore_inherited' as any)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#888', fontSize: 12, padding: '2px 6px', borderRadius: 4, whiteSpace: 'nowrap' }}
                >
                  ↺
                </button>
              )}
            </div>
          </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}
