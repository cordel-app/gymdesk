'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useMuscleName } from '@/lib/useMuscleNames';
import { MemberDialog } from '@/components/MemberDialog';
import { ExerciseCardSummary } from '@/components/ExerciseCardSummary';
import { ExerciseDetailsDialog } from '@/components/ExerciseDetailsDialog';
import { ExerciseVideoViewer } from '@/components/ExerciseMediaViewer';
import { exerciseVideoPosterUrl } from '@/lib/exerciseMedia';
import { ExerciseEntryInput } from '@/components/ExerciseEntryInput';
import {
  ENTRY_FIELDS, SERIES_MAX, emptyEntry, entrySet, entryValues, seriesValid, setsIn, type EntryDraft, type LoggedEntry,
} from '@/lib/exerciseLogEntry';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { BlockExerciseCarousel } from '@/components/BlockExerciseCarousel';
import {
  inputStyle, memberTheme, noticeStyle, primaryButtonStyle, secondaryButtonStyle,
} from '@/lib/memberChrome';

interface CatalogueExercise {
  id: number; name: string; image_thumbnail_url: string | null; primary_muscle: string | null;
}
type LoggedSet = LoggedEntry & { id: number };
interface StandaloneExercise {
  id: number; exercise_id: number; exercise_name: string; image_url?: string | null; image_thumbnail_url: string | null; primary_muscle: string | null;
  exercise_video_url?: string | null; exercise_video_thumbnail_url?: string | null;
  exercise_description?: string | null; exercise_short_description?: string | null;
  exercise_category?: string | null; exercise_equipment?: string | null;
  exercise_muscles?: string[] | null; exercise_primary_muscles?: string[] | null;
  logs: { id: number; sets: LoggedSet[] | null }[];
}

/**
 * #1916 — the **Add Exercise** section at the bottom of My Training: extra
 * exercises a member adds to the selected day without touching their plan, and
 * Register (one record of weight × reps × series, #4720) through the ordinary exercise-log model.
 * It decides nothing about eligibility: the API validates the exercise and the
 * day, and a duplicate answers 409.
 */
export function StandaloneExercises({ date }: { date: string }) {
  const t = useTranslations('training');
  const tAll = useTranslations();
  const gym = useGymFormatSettings();
  const { apiFetch } = useApiClient();
  const muscleName = useMuscleName();
  const muscleLabel = (slug: string | null) => (slug ? muscleName(slug) : null);
  const [items, setItems] = useState<StandaloneExercise[]>([]);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const [catalogue, setCatalogue] = useState<CatalogueExercise[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [draft, setDraft] = useState<EntryDraft>(emptyEntry);
  const [saving, setSaving] = useState(false);
  const [detailsItem, setDetailsItem] = useState<StandaloneExercise | null>(null);
  const [videoItem, setVideoItem] = useState<StandaloneExercise | null>(null);

  async function load() {
    try { setItems(await apiFetch<StandaloneExercise[]>(`/me/standalone-exercises?date=${date}`)); }
    catch (err: any) { setMessage(err.message ?? null); }
  }
  useEffect(() => { setOpen(null); load(); }, [date]);

  useEffect(() => {
    if (!picking) return;
    const handle = setTimeout(async () => {
      try {
        setCatalogue(await apiFetch<CatalogueExercise[]>(`/me/standalone-exercises/catalogue?q=${encodeURIComponent(query)}`));
      } catch (err: any) { setMessage(err.message ?? null); }
    }, 200);
    return () => clearTimeout(handle);
  }, [picking, query]);

  async function add(ex: CatalogueExercise) {
    try {
      await apiFetch('/me/standalone-exercises', { method: 'POST', body: JSON.stringify({ exercise_id: ex.id, date }) });
      setPicking(false); setQuery(''); setMessage(null);
      await load();
    } catch (err: any) { setMessage(err.message ?? null); }
  }

  async function remove(item: StandaloneExercise) {
    try { await apiFetch(`/me/standalone-exercises/${item.id}`, { method: 'DELETE' }); await load(); }
    catch (err: any) { setMessage(err.message ?? null); }
  }

  async function register(item: StandaloneExercise) {
    const set = entrySet(draft);
    if (saving || !set) return;
    setSaving(true);
    try {
      await apiFetch('/me/exercise-logs', {
        method: 'POST',
        body: JSON.stringify({
          standalone_exercise_id: item.id,
          logged_date: date,
          sets: [set],
        }),
      });
      setDraft(emptyEntry());
      await load();
    } catch (err: any) { setMessage(err.message ?? null); }
    finally { setSaving(false); }
  }

  // #3998: the card's media fields, named as a Training Plan exercise names
  // them, so the shared card, details modal and video viewer read them as is.
  const asExercise = (item: StandaloneExercise) => ({
    ...item,
    exercise_image_url: item.image_url ?? null,
    exercise_image_thumbnail_url: item.image_thumbnail_url,
  });

  const thumb = (url: string | null, name: string) => url
    ? <img src={url} alt="" style={styles.thumb} />
    : <span aria-hidden="true" style={{ ...styles.thumb, ...styles.thumbFallback }}>{name.charAt(0).toUpperCase()}</span>;

  return (
    <section style={styles.section} aria-label={t('standalone_title')}>
      <hr style={styles.divider} />
      <h2 style={styles.title}>{t('standalone_title')}</h2>
      <p style={styles.hint}>{t('standalone_hint')}</p>
      {message && <div style={styles.message}>{message}</div>}

      {items.length === 0 && <p style={styles.hint}>{t('standalone_empty')}</p>}
      {items.length > 0 && (
      <BlockExerciseCarousel
        groupLabel={t('standalone_title')}
        prevLabel={t('exercise_prev')} nextLabel={t('exercise_next')}
        positionLabel={(i, n) => t('exercise_position', { current: i, total: n })}
        cards={items.map((item) => (
        <div key={item.id} style={{ ...styles.card, cursor: 'pointer' }} onClick={() => setDetailsItem(item)}>
          <ExerciseCardSummary exercise={asExercise(item)} onOpen={() => setDetailsItem(item)} onPlay={() => setVideoItem(item)}
                               badge={<span style={styles.chip}>{t('standalone_chip')}</span>}>
            {muscleLabel(item.primary_muscle) && <div style={styles.meta}>{muscleLabel(item.primary_muscle)}</div>}
            {item.logs.flatMap((l) => l.sets ?? []).length > 0 && (
              <div style={styles.meta}>
                {item.logs.flatMap((l) => l.sets ?? []).map((s) => t('sets_entry', { count: setsIn(s), values: entryValues(s, { kg: tAll('progress.unit_kg'), reps: tAll('progress.unit_reps') }, gym) })).join(' · ')}
              </div>
            )}
            {item.logs.length === 0 && (
              <button type="button" onClick={(e) => { e.stopPropagation(); remove(item); }} style={styles.linkBtn}>{t('standalone_remove')}</button>
            )}
          </ExerciseCardSummary>
          <button type="button" aria-expanded={open === item.id}
                  onClick={(e) => { e.stopPropagation(); setOpen(open === item.id ? null : item.id); setDraft(emptyEntry()); }}
                  style={styles.registerBtn}>
            {t('register')}
          </button>
          {open === item.id && (
            <div style={styles.entry} onClick={(e) => e.stopPropagation()}>
              {ENTRY_FIELDS.map(([field, key]) => (
                <label key={field} style={styles.entryField}>
                  {t(key)}
                  <ExerciseEntryInput field={field} label={t(key)} draft={draft} onChange={setDraft} onEnter={() => register(item)} />
                </label>
              ))}
              <button type="button" aria-label={t('add_log')} onClick={() => register(item)}
                      disabled={saving || !entrySet(draft)} style={styles.addBtn}>+</button>
              {!seriesValid(draft.series) && <span role="alert" style={styles.entryError}>{t('series_invalid', { max: SERIES_MAX })}</span>}
            </div>
          )}
        </div>
        ))}
      />
      )}

      <button type="button" onClick={() => { setPicking(true); setMessage(null); }} style={styles.addExerciseBtn}>
        {t('standalone_add')}
      </button>

      {detailsItem && (
        <ExerciseDetailsDialog exercise={asExercise(detailsItem)} description={detailsItem.exercise_description ?? null} onClose={() => setDetailsItem(null)} />
      )}
      {videoItem?.exercise_video_url && (
        <ExerciseVideoViewer url={videoItem.exercise_video_url} poster={exerciseVideoPosterUrl(asExercise(videoItem))} name={videoItem.exercise_name} onClose={() => setVideoItem(null)} />
      )}

      {picking && (
        <MemberDialog title={t('standalone_add')} onClose={() => setPicking(false)} labelledBy="standalone-picker-title"
          actions={<button type="button" onClick={() => setPicking(false)} style={styles.closeBtn}>{t('standalone_close')}</button>}>
          <input type="search" aria-label={t('standalone_search')} placeholder={t('standalone_search')} value={query}
                 onChange={(e) => setQuery(e.target.value)} style={{ ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 8 }} />
          {catalogue.length === 0 && <p style={styles.hint}>{t('standalone_none')}</p>}
          {catalogue.map((ex) => (
            <button key={ex.id} type="button" onClick={() => add(ex)} style={styles.pickRow}>
              {thumb(ex.image_thumbnail_url, ex.name)}
              <span style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                <span style={styles.name}>{ex.name}</span>
                {muscleLabel(ex.primary_muscle) && <span style={{ ...styles.meta, display: 'block' }}>{muscleLabel(ex.primary_muscle)}</span>}
              </span>
            </button>
          ))}
        </MemberDialog>
      )}
    </section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  section: { marginTop: 8, marginBottom: 24 },
  divider: { border: 'none', borderTop: `1px solid ${memberTheme.separator}`, margin: '8px 0 16px' },
  title: { margin: 0, fontSize: 17, fontWeight: 700, color: memberTheme.title2, fontFamily: memberTheme.title2Font },
  hint: { color: memberTheme.textMuted, fontSize: 13, margin: '4px 0 12px' },
  message: { ...noticeStyle('error'), marginBottom: 12 },
  card: { marginTop: 8, padding: 0, overflow: 'hidden', borderRadius: 12, border: `1px solid ${memberTheme.separator}`, background: memberTheme.contentSurface },
  thumb: { width: 48, height: 48, borderRadius: 8, objectFit: 'cover', flex: '0 0 auto', background: memberTheme.pageBackground },
  thumbFallback: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: memberTheme.textMuted, fontWeight: 700 },
  name: { fontSize: 15, fontWeight: 600, color: memberTheme.text },
  meta: { fontSize: 12, color: memberTheme.textMuted, marginTop: 2 },
  chip: { marginLeft: 6, fontSize: 10, fontWeight: 600, borderRadius: 999, padding: '1px 6px', color: memberTheme.title2, background: `color-mix(in srgb, ${memberTheme.title2} 12%, ${memberTheme.surface})` },
  linkBtn: { ...secondaryButtonStyle, alignSelf: 'flex-start', marginTop: 6, padding: '6px 10px', borderRadius: 6, fontSize: 12 },
  registerBtn: { ...primaryButtonStyle, display: 'block', boxSizing: 'border-box', margin: '8px 12px 12px', width: 'calc(100% - 24px)', padding: '10px 14px', borderRadius: 8, fontSize: 14, fontWeight: 600 },
  entry: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end', margin: '0 12px 12px' },
  entryField: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, fontWeight: 600, color: memberTheme.textMuted },
  entryError: { flexBasis: '100%', fontSize: 12, color: memberTheme.statusError },
  addBtn: { ...secondaryButtonStyle, padding: '8px 14px', borderRadius: 6, fontSize: 13, fontWeight: 600 },
  addExerciseBtn: { ...primaryButtonStyle, display: 'inline-block', width: 'auto', marginTop: 16, boxSizing: 'border-box', padding: '10px 18px', borderRadius: 8, fontSize: 14, fontWeight: 600 },
  closeBtn: { ...secondaryButtonStyle, padding: '8px 14px', borderRadius: 6, fontSize: 13, fontWeight: 600 },
  pickRow: { display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '8px 0', background: 'none', border: 'none', borderTop: `1px solid ${memberTheme.separator}`, cursor: 'pointer', color: memberTheme.text },
};
