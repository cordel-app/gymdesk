'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { memberTheme } from '@/lib/memberChrome';
import { ImagePreviewButton } from './ImagePreview';

/**
 * #932 §4 — one image-plus-name row of My Nutrition, shared by the plan's
 * **Dietary Restrictions** and its **Nutrition Goals** so the two sections
 * cannot drift apart: image size, aspect ratio, border radius, alignment,
 * spacing, typography and the missing-image fallback are decided here and
 * nowhere else.
 *
 * Deliberately dumb, like `NutritionFoodCard` (#722): it renders the strings it
 * is handed and resolves nothing. The image is the Nutrition Library item's own
 * transparent PNG, so it is drawn `contain` at 1:1 and never stretched, and one
 * that is missing or fails to load falls back to the same `nutrition.no_image`
 * placeholder the food card uses (§3) — the name stays visible either way.
 *
 * A goal passes `imageUrl={null}` today and therefore reads as that fallback:
 * `member_nutrition_plan_goals` carries no link to a food, and giving it one is
 * the follow-up work tracked on the issue. When that link lands, this row fills
 * itself with no change here.
 */
export function NutritionItemRow({ name, imageUrl = null, detail = null, actions = null, crossed = false }: {
  name: string;
  imageUrl?: string | null;
  detail?: string | null;
  /** Rendered under the card's text (a goal's Mark Done, a restriction's own state). */
  actions?: React.ReactNode;
  /** #1787 — draws a theme-coloured cross over the image (dietary restrictions). */
  crossed?: boolean;
}) {
  const t = useTranslations();
  const [imageBroken, setImageBroken] = useState(false);

  const imageSrc = imageBroken ? null : imageUrl;

  return (
    <article style={styles.card}>
      <div style={styles.imageBox}>
        {imageSrc ? (
          <ImagePreviewButton src={imageSrc} alt={t('nutrition.food_image_alt', { name })} title={name} description={detail}>
            <img
              src={imageSrc}
              alt={t('nutrition.food_image_alt', { name })}
              loading="lazy"
              decoding="async"
              style={styles.image}
              onError={() => setImageBroken(true)}
            />
          </ImagePreviewButton>
        ) : (
          <span style={styles.placeholder}>{t('nutrition.no_image')}</span>
        )}
        {crossed && (
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false" style={styles.cross} data-testid="restriction-cross">
            <path d="M12 12 L88 88 M88 12 L12 88" stroke={memberTheme.surface} strokeWidth={11} strokeLinecap="round" fill="none" vectorEffect="non-scaling-stroke" />
            <path d="M12 12 L88 88 M88 12 L12 88" stroke={memberTheme.statusError} strokeWidth={7} strokeLinecap="round" fill="none" vectorEffect="non-scaling-stroke" />
          </svg>
        )}
      </div>
      <div style={{ ...styles.body, paddingBottom: actions ? 0 : 12 }}>
        <p style={styles.name}>{name}</p>
        {detail && <p style={styles.detail}>{detail}</p>}
      </div>
      {actions && <div style={styles.actions}>{actions}</div>}
    </article>
  );
}

/**
 * #1700 — the grid the Nutrition Goals lay their cards out in (the restrictions are a carousel since #4702): the same constrained
 * card width as a My Training exercise card (`BlockExerciseCarousel`'s slide,
 * 300px at most), so a card never stretches across the whole section.
 */
export const nutritionItemGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(240px, 100%), 300px))',
  justifyContent: 'start',
  gap: 12,
  padding: '14px 0',
};

/** #1700 — the My Training exercise card's frame, image, text and action metrics. */
const styles: Record<string, React.CSSProperties> = {
  card:        { padding: 0, overflow: 'hidden', borderRadius: 12, border: `1px solid ${memberTheme.separator}`, background: memberTheme.contentSurface, height: '100%', display: 'flex', flexDirection: 'column', boxSizing: 'border-box', minWidth: 0 },
  imageBox:    { aspectRatio: '1 / 1', width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: memberTheme.pageBackground, overflow: 'hidden', position: 'relative' },
  cross:       { position: 'absolute', inset: '12%', width: '76%', height: '76%', pointerEvents: 'none' },
  image:       { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
  placeholder: { color: memberTheme.textMuted, fontSize: 12, textAlign: 'center', padding: '0 12px' },
  body:        { paddingTop: 8, paddingLeft: 12, paddingRight: 12, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 },
  name:        { margin: 0, fontSize: 15, fontWeight: 600, color: memberTheme.text },
  detail:      { margin: 0, fontSize: 12, color: memberTheme.textMuted },
  actions:     { padding: '8px 12px 12px' },
};
