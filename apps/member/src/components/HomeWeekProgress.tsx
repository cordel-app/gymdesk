'use client';

import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { WeekDonut } from '@/lib/homeWeekProgress';
import { memberTheme, sectionCardStyle } from '@/lib/memberChrome';

const SIZE = 64;
const STROKE = 7;

/** #4762: Home's weekly progress donuts. Presentational: which ones, and their figures, arrive decided. */
export function HomeWeekProgress({ donuts }: { donuts: WeekDonut[] }) {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  if (donuts.length === 0) return null;
  return (
    <section style={styles.section}>
      <h2 style={styles.h2}>{t('home.week_progress')}</h2>
      <div style={styles.row}>
        {donuts.map((d) => {
          const label = t(d.labelKey as any);
          return (
            <button
              key={d.section}
              type="button"
              style={styles.card}
              aria-label={t('home.week_progress_item', { section: label, percent: d.percent })}
              onClick={() => router.push(`/${locale}${d.path}`)}
            >
              <span aria-hidden="true" style={styles.donut}>
                <Ring percent={d.percent} />
                <span style={styles.percent}>{d.percent}%</span>
              </span>
              <span aria-hidden="true" style={styles.label}>{label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** `pathLength` 100 makes the dash the percentage itself; 0 % draws the track alone. */
function Ring({ percent }: { percent: number }) {
  const circle = { cx: SIZE / 2, cy: SIZE / 2, r: (SIZE - STROKE) / 2, fill: 'none', strokeWidth: STROKE };
  return (
    <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} style={styles.ring}>
      <circle {...circle} style={{ stroke: memberTheme.separator }} />
      {percent > 0 && (
        <circle {...circle} pathLength={100} strokeDasharray={`${percent} 100`} style={{ stroke: memberTheme.statusSuccess }} />
      )}
    </svg>
  );
}

const styles: Record<string, React.CSSProperties> = {
  section: { marginBottom: 20 },
  h2:      { margin: '0 0 10px', fontSize: 13, fontWeight: 700, color: memberTheme.title2, fontFamily: memberTheme.title2Font, textTransform: 'uppercase', letterSpacing: '0.05em' },
  row:     { display: 'flex', gap: 12 },
  card:    { ...sectionCardStyle, flex: '1 1 0', minWidth: 0, padding: '12px 8px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start', gap: 8, textAlign: 'center', cursor: 'pointer' },
  donut:   { position: 'relative', display: 'inline-flex', width: SIZE, height: SIZE, flexShrink: 0 },
  ring:    { display: 'block', transform: 'rotate(-90deg)' },
  percent: { position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, fontWeight: 700, color: memberTheme.text, fontVariantNumeric: 'tabular-nums' },
  label:   { maxWidth: '100%', fontSize: 14, fontWeight: 600, color: memberTheme.text, overflowWrap: 'anywhere' },
};
