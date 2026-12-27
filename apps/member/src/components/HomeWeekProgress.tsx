'use client';

import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { HomeDonut } from '@/lib/homeWeekProgress';
import { memberTheme } from '@/lib/memberChrome';

const SIZE = 56;
const STROKE = 6;
/** See-through, because Home can carry the General background image. */
const TRACK = `color-mix(in srgb, ${memberTheme.title2} 22%, transparent)`;

/**
 * #4762: Home's progress donuts. Presentational: which ones, and their figures, arrive decided.
 * #4805: drawn on the page itself, with no card and no heading, so the text and the track take the
 * colour of Home's own headings (`title2`), which a gym picks to read on its page background.
 * #4810: a weekly figure says "(this week)" under its title; My Goals' is overall and does not.
 */
export function HomeWeekProgress({ donuts }: { donuts: HomeDonut[] }) {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  if (donuts.length === 0) return null;
  return (
    <div style={styles.row}>
      {donuts.map((d) => {
        const label = t(d.labelKey as any);
        return (
          <button
            key={d.section}
            type="button"
            style={styles.item}
            aria-label={t(d.weekly ? 'home.week_progress_item' : 'home.overall_progress_item', { section: label, percent: d.percent })}
            onClick={() => router.push(`/${locale}${d.path}`)}
          >
            <span aria-hidden="true" style={styles.donut}>
              <Ring percent={d.percent} />
              <span style={styles.percent}>{d.percent}%</span>
            </span>
            <span aria-hidden="true" style={styles.label}>
              {label}
              {d.weekly && <span style={styles.period}>{t('home.progress_this_week')}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** `pathLength` 100 makes the dash the percentage itself; 0 % draws the track alone. */
function Ring({ percent }: { percent: number }) {
  const circle = { cx: SIZE / 2, cy: SIZE / 2, r: (SIZE - STROKE) / 2, fill: 'none', strokeWidth: STROKE };
  return (
    <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} style={styles.ring}>
      <circle {...circle} style={{ stroke: TRACK }} />
      {percent > 0 && (
        <circle {...circle} pathLength={100} strokeDasharray={`${percent} 100`} style={{ stroke: memberTheme.primaryButton }} />
      )}
    </svg>
  );
}

const styles: Record<string, React.CSSProperties> = {
  row:     { display: 'flex', gap: 12, marginBottom: 12 },
  item:    { flex: '1 1 0', minWidth: 0, padding: 0, background: 'transparent', border: 'none', borderRadius: 8, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, textAlign: 'center', cursor: 'pointer' },
  donut:   { position: 'relative', display: 'inline-flex', width: SIZE, height: SIZE, flexShrink: 0 },
  ring:    { display: 'block', transform: 'rotate(-90deg)' },
  percent: { position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, color: memberTheme.title2, fontFamily: memberTheme.title2Font, fontVariantNumeric: 'tabular-nums' },
  label:   { maxWidth: '100%', fontSize: 13, lineHeight: 1.2, fontWeight: 600, color: memberTheme.title2, fontFamily: memberTheme.title2Font, overflowWrap: 'anywhere' },
  period:  { display: 'block', fontSize: 11, fontWeight: 400 },
};
