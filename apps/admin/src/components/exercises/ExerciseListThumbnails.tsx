'use client';

import React from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { SAFE_IMAGE_SRC } from '@/lib/exerciseImageUpload';
import { ExerciseInfoModal } from './ExerciseInfoModal';
import { type ExerciseGenderMediaValues } from '@/lib/exerciseGenderMedia';

const SIZE = 28;

const thumbStyle: React.CSSProperties = {
  width: SIZE, height: SIZE, borderRadius: '50%', objectFit: 'cover', flexShrink: 0,
  background: 'var(--gd-app-bg, #f3f4f6)', border: '1px solid var(--gd-card-border, #e5e7eb)', boxSizing: 'border-box',
};

function Thumb({ src, label, onOpen }: { src: string | null; label: string; onOpen?: () => void }) {
  const [broken, setBroken] = React.useState(false);
  const show = !!src && SAFE_IMAGE_SRC.test(src) && !broken;
  if (show) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src!} alt={label} title={label} loading="lazy" onError={() => setBroken(true)}
        onClick={(e) => {
          // #4656: the thumbnail opens the details and does nothing else — not
          // the row's expand (propagation), and not the checkbox of a row that
          // is a <label>, as the Import modal's are (the label's activation is
          // the click's default action, which stopPropagation does not cancel).
          e.stopPropagation();
          if (!onOpen) return;
          e.preventDefault();
          onOpen();
        }} style={{ ...thumbStyle, cursor: onOpen ? 'zoom-in' : 'default' }} />
    );
  }
  // Neutral placeholder: a missing variant never hides the other one.
  return <span role="img" aria-label={label} title={label} style={{ ...thumbStyle, display: 'inline-block' }} />;
}

/**
 * The male and female thumbnails shown before an exercise's name in the Base
 * Exercises and Exercises lists (#1561). Presentation only: it draws the two
 * thumbnails the API reports. Since #1704 each position has already fallen back,
 * on its own, to the primary muscle's image of that sex (server-side).
 *
 * #4656: the Import Exercises modal wears the same component before each Base
 * Exercise's name, so the two views share one thumbnail and one details modal.
 * The modal is portalled to `document.body`: rendered in place it would sit
 * inside the import row's <label> (whose activation would tick the checkbox on
 * every click in the modal) and inherit the dimmed opacity of an
 * already-imported row.
 */
export function ExerciseListThumbnails({ exercise }: {
  exercise: ExerciseGenderMediaValues & {
    id?: number;
    name?: string;
    effective_image_male_thumbnail_url?: string | null;
    effective_image_female_thumbnail_url?: string | null;
  };
}) {
  const t = useTranslations('exercises');
  const [open, setOpen] = React.useState<'male' | 'female' | null>(null);
  const onOpen = (g: 'male' | 'female') => (exercise.id != null ? () => setOpen(g) : undefined);
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
      <Thumb src={exercise.effective_image_male_thumbnail_url ?? exercise.image_male_thumbnail_url ?? null} label={t('gender_male')} onOpen={onOpen('male')} />
      <Thumb src={exercise.effective_image_female_thumbnail_url ?? exercise.image_female_thumbnail_url ?? null} label={t('gender_female')} onOpen={onOpen('female')} />
      {open && exercise.id != null && typeof document !== 'undefined' && createPortal(
        <ExerciseInfoModal exerciseId={exercise.id} fallbackName={exercise.name} gender={open} onClose={() => setOpen(null)} />,
        document.body,
      )}
    </span>
  );
}
