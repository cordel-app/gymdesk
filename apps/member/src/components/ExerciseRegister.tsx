'use client';

import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { ExerciseEntryInput } from '@/components/ExerciseEntryInput';
import {
  SERIES_MAX, emptyEntry, entryBody, entryFields, entryLabel, entryText, fieldInvalid, isRepeatOfSave, logEntries, nextEntry, pendingSave,
  type EntryDraft, type EntryForm, type LoggedEntry, type PendingSave,
} from '@/lib/exerciseLogEntry';
import { formatGymDate } from '@/lib/gymFormat';
import { gymToday } from '@/lib/memberProgress';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { memberTheme, noticeStyle, primaryButtonStyle, secondaryButtonStyle } from '@/lib/memberChrome';

/**
 * #4898 — *Register* on an exercise card, the same for a planned and an added exercise. Opening
 * it replaces the button with the member's last session before `date` (read-only), one field per
 * metric the exercise records plus Series, Save / Cancel and what is recorded on `date`. Only Save
 * stores anything, and it leaves the form open for the next entry; Cancel leaves it. The metrics
 * are read each time it opens, so a change made by the gym applies at once.
 */
export function ExerciseRegister({ exerciseId, target, date, open, onOpenChange, onSaved, onSavingChange, onViewProgress }: {
  exerciseId: number;
  /** What the log is of: exactly one of the two, as `POST /me/exercise-logs` takes it. */
  target: { workout_exercise_id: number } | { standalone_exercise_id: number };
  date: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void | Promise<void>;
  onSavingChange?: (saving: boolean) => void;
  /** Opens the exercise in My Progress; absent when the member has no such tab. */
  onViewProgress?: (exerciseId: number) => void;
}) {
  const t = useTranslations();
  const gym = useGymFormatSettings();
  const { apiFetch } = useApiClient();
  const [form, setForm] = useState<EntryForm | null>(null);
  const [draft, setDraft] = useState<EntryDraft>(emptyEntry);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // A second click lands before React re-renders the disabled button, so the guard is a ref.
  const inFlight = useRef(false);
  const pending = useRef<PendingSave | null>(null);
  const savedAt = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setForm(null); setDraft(emptyEntry()); setError(null); setSaved(false);
    pending.current = null; savedAt.current = null;
    apiFetch<EntryForm>(`/me/exercise-logs/entry-form?exercise=${exerciseId}&date=${date}`)
      .then((f) => { if (!cancelled) setForm(f); })
      .catch(() => { if (!cancelled) setError(t('training.entry_error')); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, exerciseId, date, apiFetch]);

  const body = form ? entryBody(draft, form.recorded_metrics) : null;

  async function save() {
    if (inFlight.current || !body || isRepeatOfSave(savedAt.current, Date.now())) return;
    inFlight.current = true;
    setSaving(true); onSavingChange?.(true); setError(null); setSaved(false);
    const payload = { ...target, logged_date: date, ...body };
    pending.current = pendingSave(pending.current, payload, () => crypto.randomUUID());
    try {
      const log = await apiFetch<{ duration_seconds: number | null; sets: LoggedEntry[] | null }>('/me/exercise-logs', { method: 'POST', body: JSON.stringify({ ...payload, entry_key: pending.current.key }) });
      pending.current = null;
      savedAt.current = Date.now();
      setForm((f) => f && { ...f, day_entries: [...f.day_entries, ...logEntries(log)] });
      setDraft(nextEntry);
      setSaved(true);
      await onSaved?.();
    } catch (err: any) { setError(err.message ?? t('common.error')); }
    finally { inFlight.current = false; setSaving(false); onSavingChange?.(false); }
  }

  if (!open) {
    return (
      <button type="button" onClick={(e) => { e.stopPropagation(); onOpenChange(true); }} style={styles.registerBtn}>
        {t('training.register')}
      </button>
    );
  }

  const fields = form ? entryFields(form.recorded_metrics) : [];
  const last = form?.last_session ?? null;
  const dayEntries = form?.day_entries ?? [];
  const dateText = (d: string) => formatGymDate(`${d}T00:00:00Z`, { ...gym, time_zone: 'UTC' });
  return (
    <div style={styles.body} onClick={(e) => e.stopPropagation()}>
      {!form && !error && <p style={styles.muted}>{t('training.entry_loading')}</p>}
      {form && (
        <>
          <div style={styles.last}>
            {last ? (
              <>
                <strong style={styles.lastTitle}>
                  {t('training.last_session', { date: dateText(last.logged_date) })}
                </strong>
                {last.entries.length === 0 ? <span>—</span> : last.entries.map((entry) => (
                  <span key={entry.set_number}>{entryText(entry, t, gym)}</span>
                ))}
              </>
            ) : <span>{t('training.last_session_none')}</span>}
          </div>
          <div style={styles.fields}>
            {fields.map((field) => {
              const { labelKey, unitKey } = entryLabel(field);
              return (
                <label key={field} style={styles.field}>
                  <span>{t(labelKey)}{unitKey ? ` (${t(unitKey)})` : ''}</span>
                  <ExerciseEntryInput field={field} draft={draft} onChange={(next) => { setDraft(next); setSaved(false); }} onEnter={save}
                                      placeholder={field === 'pace' ? t('training.pace_hint') : undefined} />
                </label>
              );
            })}
          </div>
          {fieldInvalid(draft, 'series') && (
            <p role="alert" style={styles.fieldError}>{t('training.series_invalid', { max: SERIES_MAX })}</p>
          )}
          {fields.some((f) => f !== 'series' && fieldInvalid(draft, f)) && (
            <p role="alert" style={styles.fieldError}>{t('training.entry_metric_invalid')}</p>
          )}
        </>
      )}
      {error && <p role="alert" style={styles.error}>{error}</p>}
      <div style={styles.actions}>
        <button type="button" onClick={save} disabled={saving || !body} style={{ ...styles.saveBtn, ...(saving || !body ? styles.disabled : {}) }}>
          {t('training.entry_save')}
        </button>
        <button type="button" onClick={() => onOpenChange(false)} disabled={saving} style={styles.cancelBtn}>
          {t('training.entry_cancel')}
        </button>
      </div>
      {saved && <p role="status" style={styles.saved}>{t('training.logged')}</p>}
      {onViewProgress && (
        <button type="button" onClick={() => onViewProgress(exerciseId)} disabled={saving} style={styles.progressBtn}>
          {t('training.view_progress')}
        </button>
      )}
      {dayEntries.length > 0 && (
        <div style={styles.day}>
          <strong style={styles.lastTitle}>
            {date === gymToday(new Date(), gym.time_zone) ? t('training.today_entries') : t('training.day_entries', { date: dateText(date) })}
          </strong>
          <ol style={styles.dayList}>
            {dayEntries.map((entry, i) => <li key={i}>{entryText(entry, t, gym)}</li>)}
          </ol>
        </div>
      )}
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  registerBtn: { ...primaryButtonStyle, display: 'block', boxSizing: 'border-box', width: 'calc(100% - 24px)', margin: '8px 12px 12px', padding: '10px 14px', borderRadius: 8, fontSize: 14, fontWeight: 600 },
  saved: { margin: '10px 0 0', fontSize: 13, color: memberTheme.statusSuccess },
  body: { margin: '10px 12px 12px', padding: 10, background: memberTheme.pageBackground, borderRadius: 8, cursor: 'default' },
  last: { display: 'flex', flexDirection: 'column', gap: 2, marginBottom: 12, paddingBottom: 10, borderBottom: `1px solid ${memberTheme.separator}`, fontSize: 13, color: memberTheme.textMuted, overflowWrap: 'anywhere' },
  lastTitle: { color: memberTheme.text, fontWeight: 600 },
  // As many columns as fit, each wide enough to type in; the rest go to the next line.
  fields: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(96px, 100%), 1fr))', gap: 10, alignItems: 'end' },
  field: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, fontSize: 12, fontWeight: 600, color: memberTheme.textMuted },
  fieldError: { margin: '8px 0 0', fontSize: 12, color: memberTheme.statusError },
  error: { ...noticeStyle('error'), margin: '10px 0 0' },
  muted: { margin: 0, fontSize: 13, color: memberTheme.textMuted },
  actions: { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  saveBtn: { ...primaryButtonStyle, flex: '1 1 120px', padding: '10px 14px', borderRadius: 8, fontSize: 14, fontWeight: 600 },
  cancelBtn: { ...secondaryButtonStyle, flex: '1 1 120px', padding: '10px 14px', borderRadius: 8, fontSize: 14, fontWeight: 600 },
  progressBtn: { ...secondaryButtonStyle, width: '100%', boxSizing: 'border-box', marginTop: 8, padding: '10px 14px', borderRadius: 8, fontSize: 14, fontWeight: 600 },
  day: { marginTop: 12, paddingTop: 10, borderTop: `1px solid ${memberTheme.separator}`, fontSize: 13, color: memberTheme.textMuted, overflowWrap: 'anywhere' },
  dayList: { margin: '4px 0 0', padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 2 },
  disabled: { opacity: 0.5, cursor: 'not-allowed' },
};
