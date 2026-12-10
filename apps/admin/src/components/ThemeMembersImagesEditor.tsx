'use client';

import { useRef } from 'react';
import { readOnlyStyle, dangerBtnSmall } from '@/components/ui';
import { secondaryBtnSmall } from '@/components/formChrome';
import type { GymStorageBlock } from '@/lib/gymStorageReadiness';
import type { ThemeTokens } from '@/lib/themeTokens';
import { isSectionBackgroundEnabled, isSectionBackgroundSlot, withSectionBackground } from '@/lib/membersSectionBackgrounds';

// #725: the Members App background images of one Custom Theme — one fixed slot
// per Members section, edited inside the existing Theme editor. Since #1038 it
// renders as the `Images` subsection of **Members App** rather than as a
// top-level Theme section, and it carries My Goals (`personal_goals`) too, and
// since #1158 My Next Bookings (`next_bookings`), the dashboard card's own
// artwork beside — never shared with — the My Bookings tile's.
//
// Presentational, like the rest of `ThemeSectionEditor`: it never fetches,
// never uploads and never persists. The page owns the draft (a picked file, a
// queued removal) and performs both calls on Save, which is what makes
// "Upload + Cancel does not persist" and "Remove + Cancel preserves the
// existing reference" true — the same lifecycle the logo has had since #188.

/**
 * The slots, in the order the Members App presents the sections — which is also
 * the order #1038 lists them in, My Goals between My Products and the general
 * background. Mirrors `MEMBER_IMAGE_SLOTS` on the API side (the stored values
 * are the same set; only the order here is the UI's).
 *
 * A slot's **label** is the Members App's own name for the section it paints
 * (`members_image_<slot>`), and its **id** is what the object key and the
 * `theme_member_images` row are written under — so #1151 renamed the
 * `membership` slot's label to *My Products*, after #1116 renamed the card,
 * and left the id exactly as it is. Renaming an id would strand every object
 * already stored under the old one.
 */
export const MEMBER_IMAGE_SLOTS = ['training', 'nutrition', 'calendar', 'bookings', 'next_bookings', 'membership', 'personal_goals', 'background'] as const;

export type MemberImageSlot = (typeof MEMBER_IMAGE_SLOTS)[number];

/** What the API returns on a theme: one nullable URL per slot. */
export type MembersImages = Record<`${MemberImageSlot}_url`, string | null>;

/** Accepted by the server (`MEMBER_IMAGE_MIME_TYPES`) — kept in step by hand. */
export const MEMBER_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp';

/** 4 MB, the server's `MEMBER_IMAGE_MAX_BYTES`; rejected here too, for a
 *  message the admin gets before the upload rather than after it. */
export const MEMBER_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

interface ThemeMembersImagesEditorProps {
  /** Per slot: the URL/data-URL to show, or null for "not configured". */
  previews: Record<MemberImageSlot, string | null>;
  onPick: (slot: MemberImageSlot, file: File) => void;
  onRemove: (slot: MemberImageSlot) => void;
  /** Typed loosely — callers pass their namespaced `useTranslations()`. */
  t: (key: any) => string;
  /** A Base Theme viewed from a gym: Members images are out of scope for it. */
  readOnly?: boolean;
  /**
   * #823: why an upload into this gym's Cloudflare folder is unavailable, or
   * `null` when it is available. Decided by the page, like every other decision
   * here — the Base Themes screen leaves it `null`, since a Base Theme's slots
   * live under the platform root (`cordel/themes/…`) and no gym's bucket gates
   * them.
   *
   * When set, every slot's `Upload image` is disabled together with its file
   * input, so no picker opens and no upload is attempted; the reason is stated
   * once for the section. The previews and each configured slot's `Remove` are
   * untouched — removing a slot deletes its row, not an object (#725).
   */
  storageBlock?: GymStorageBlock;
  /**
   * #830: per slot, whether the last Save failed on it. The diagnostic is
   * rendered once above the sections; this marks which slot it belongs to,
   * which is the visible half of "each upload handles its own errors
   * independently" — one rejected slot no longer keeps the other five from being
   * saved, so the admin has to be able to tell which one is still pending.
   */
  slotErrors?: Record<MemberImageSlot, boolean>;
  /**
   * #3836: the Theme's token draft and its setter, for each section slot's
   * **Use as background in section** checkbox. The choice is a token, so it is
   * persisted by the Theme's own Save and discarded by its Cancel like every
   * other setting. Absent, no checkbox is drawn.
   */
  tokens?: ThemeTokens;
  onTokensChange?: (next: ThemeTokens) => void;
}

export function ThemeMembersImagesEditor({ previews, onPick, onRemove, t, readOnly = false, storageBlock = null, slotErrors, tokens, onTokensChange }: ThemeMembersImagesEditorProps) {
  return (
    <div>
      <p style={{ margin: '0 0 12px', fontSize: 12, color: '#888' }}>{t('members_images_hint')}</p>
      {!readOnly && storageBlock && (
        <p style={{ margin: '0 0 12px', fontSize: 12, color: '#c0392b' }}>
          {t(`members_image_upload_${storageBlock}`)}
        </p>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 16 }}>
        {MEMBER_IMAGE_SLOTS.map((slot) => (
          <MemberImageSlotField
            key={slot}
            slot={slot}
            preview={previews[slot]}
            onPick={onPick}
            onRemove={onRemove}
            t={t}
            readOnly={readOnly}
            storageBlock={storageBlock}
            failed={slotErrors?.[slot] ?? false}
            useAsBackground={tokens && isSectionBackgroundSlot(slot) ? isSectionBackgroundEnabled(tokens, slot) : null}
            onUseAsBackgroundChange={tokens && onTokensChange && isSectionBackgroundSlot(slot)
              ? (on) => onTokensChange(withSectionBackground(tokens, slot, on))
              : undefined}
          />
        ))}
      </div>
    </div>
  );
}

function MemberImageSlotField({
  slot,
  preview,
  onPick,
  onRemove,
  t,
  readOnly,
  storageBlock,
  failed,
  useAsBackground,
  onUseAsBackgroundChange,
}: {
  slot: MemberImageSlot;
  preview: string | null;
  onPick: (slot: MemberImageSlot, file: File) => void;
  onRemove: (slot: MemberImageSlot) => void;
  t: (key: any) => string;
  readOnly: boolean;
  storageBlock: GymStorageBlock;
  failed: boolean;
  /** #3836: `null` for a slot with no checkbox (the General background, a card-only slot). */
  useAsBackground: boolean | null;
  onUseAsBackgroundChange?: (on: boolean) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <div>
      <p style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 600 }}>{t(`members_image_${slot}`)}</p>
      <div
        style={{
          height: 96,
          borderRadius: 6,
          border: '1px solid #eee',
          // The preview is the background of its own box, `cover` and centred —
          // the same treatment the Members App gives it, so what the admin sees
          // here is what the member gets.
          background: preview ? `center / cover no-repeat url(${JSON.stringify(preview)})` : 'var(--gd-app-bg, #f5f5f5)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 8,
        }}
      >
        {!preview && <span style={{ fontSize: 12, color: '#888' }}>{t('members_image_none')}</span>}
      </div>
      {failed && (
        <p style={{ margin: '0 0 6px', fontSize: 12, color: '#c0392b' }}>{t('asset_save_failed')}</p>
      )}
      {useAsBackground !== null && (
        // #3836: disabled with no image, so the box can never point a page at
        // an empty background; a stored `true` with no image has no effect,
        // since the Members App falls back to the General background.
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '0 0 8px', fontSize: 12, cursor: readOnly || !preview ? 'default' : 'pointer' }}>
          <input
            type="checkbox"
            checked={useAsBackground}
            disabled={readOnly || !preview || !onUseAsBackgroundChange}
            onChange={(e) => onUseAsBackgroundChange?.(e.target.checked)}
          />
          {t('members_image_use_as_background')}
        </label>
      )}
      {!readOnly && (
        <>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={storageBlock !== null}
              title={storageBlock ? t(`members_image_upload_${storageBlock}`) : undefined}
              style={readOnlyStyle(secondaryBtnSmall, storageBlock !== null)}
            >
              {t('members_image_upload')}
            </button>
            {preview && (
              <button type="button" onClick={() => onRemove(slot)} style={dangerBtnSmall()}>
                {t('members_image_remove')}
              </button>
            )}
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept={MEMBER_IMAGE_ACCEPT}
            style={{ display: 'none' }}
            disabled={storageBlock !== null}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onPick(slot, file);
              // Reset so picking the same file twice still fires a change.
              e.target.value = '';
            }}
          />
        </>
      )}
    </div>
  );
}
