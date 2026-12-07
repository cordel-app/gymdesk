'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { ExerciseMedia } from '@/components/ExerciseMedia';
import { exerciseVideoKind, type ExerciseMedia as ExerciseMediaFields } from '@/lib/exerciseMedia';
import { memberTheme } from '@/lib/memberChrome';

/**
 * #1527 / #3998 — the top of an exercise card in My Training: the full-width
 * image, the name with its play button when the exercise has a video, and a
 * line of facts beneath it. A Training Plan exercise and an exercise added
 * through **Add Exercise** render this one component, so the two cards cannot
 * drift apart.
 *
 * Presentational: the caller owns what opening and playing do. `onOpen` is the
 * keyboard activation of the card (the caller puts the click on the card
 * itself, as the Register button below it must not open the details); `onPlay`
 * opens an uploaded video, while an external one opens in a new tab. The play
 * button exists only when the exercise has a video, and neither it nor the
 * external link bubbles to the card.
 */
export function ExerciseCardSummary({ exercise, onOpen, onPlay, badge, children }: {
  exercise: ExerciseMediaFields & { exercise_name: string };
  onOpen: () => void;
  onPlay: () => void;
  /** Shown beside the name, after the play button (e.g. a chip). */
  badge?: React.ReactNode;
  /** The facts line(s) under the name. */
  children?: React.ReactNode;
}) {
  const t = useTranslations();
  const name = exercise.exercise_name;
  const videoUrl = exercise.exercise_video_url ?? null;
  const videoKind = exerciseVideoKind(videoUrl);
  const playLabel = t('exercise_media.play_video_of', { name });

  return (
    <div style={styles.square}
         role="button" tabIndex={0} aria-label={name}
         onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen(); } }}>
      <div style={styles.media}><ExerciseMedia exercise={exercise} fill /></div>
      <div style={{ ...styles.info, padding: '0 12px' }}>
        <span style={styles.nameRow}>
          <span style={styles.name}>{name}</span>
          {videoUrl && videoKind === 'external' && (
            <a href={videoUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}
               aria-label={playLabel} style={styles.playBtn}>▶</a>
          )}
          {videoUrl && videoKind !== null && videoKind !== 'external' && (
            <button type="button" onClick={(e) => { e.stopPropagation(); onPlay(); }}
                    aria-label={playLabel} style={styles.playBtn}>▶</button>
          )}
          {badge}
        </span>
        {children}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  square: { width: '100%', display: 'flex', flexDirection: 'column', gap: 8, boxSizing: 'border-box' },
  media: { display: 'block', width: '100%' },
  info: { display: 'flex', flexDirection: 'column', gap: 2, width: '100%' },
  nameRow: { display: 'flex', alignItems: 'center', gap: 8 },
  name: { fontSize: 15, fontWeight: 600, color: memberTheme.text },
  playBtn: { flex: '0 0 auto', width: 28, height: 28, borderRadius: '50%', padding: 0, border: 'none', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, lineHeight: 1, textDecoration: 'none', background: memberTheme.primaryButton, color: memberTheme.primaryButtonText },
};
