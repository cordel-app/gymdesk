'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { primaryBtnStyle } from '@/components/ui';
import { filterControlStyle } from '@/components/FilterBar';
import { modalActionsRowStyle, secondaryBtnStyle } from '@/components/formChrome';
import { cascadeSections, type CascadeImportResult, type CascadePreview } from './cascadeImportPreview';

/**
 * #3334 stage 2: Import System Training Plan Templates — pick System templates
 * (the platform's `gym_id IS NULL` rows) and copy them into this gym in one
 * request (`POST /training-plan-templates/import`). Same shape as the Exercises,
 * Products and Professional Services import modals: server-side filter, selection
 * keyed by id and kept across filter changes, already-imported rows shown and not
 * selectable (`imported_template_id`, the API's own answer).
 *
 * #3337 stage 2: Import does not import straight away. It asks the API for the
 * cascade (`POST /import/preview`, which writes nothing) and the modal turns
 * into *Confirm Cascading Import*: the Workout Templates that will be created
 * or updated and the Exercises the gym is missing, each once across the
 * selection. Cancel closes with nothing written; Confirm runs `POST /import`,
 * which executes that same plan in one transaction.
 */

export interface BaseTemplateOption {
  id: number;
  name: string;
  description: string | null;
  num_days: number;
  imported_template_id: number | null;
}

export type ImportTemplatesResult = CascadeImportResult;

interface Props {
  open: boolean;
  onCancel: () => void;
  /** Called after a successful import so the page can refresh and toast. */
  onImported: (result: ImportTemplatesResult) => void;
}

export function ImportTrainingPlanTemplatesModal({ open, onCancel, onImported }: Props) {
  const t = useTranslations('training_plan_templates');
  const { apiFetch } = useApiClient();

  const [q, setQ] = useState('');
  const [rows, setRows] = useState<BaseTemplateOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The cascade the API answered for the current selection; non-null = the confirmation step.
  const [preview, setPreview] = useState<CascadePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  // A slow unfiltered response must not land after a faster filtered one.
  const loadSeq = useRef(0);

  const load = useCallback(async (query: string) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('name', query.trim());
      const qs = params.toString();
      const result = await apiFetch<BaseTemplateOption[]>(`/training-plan-templates/base${qs ? `?${qs}` : ''}`);
      if (seq !== loadSeq.current) return;
      setRows(result);
      setError(null);
    } catch (err: any) {
      if (seq !== loadSeq.current) return;
      setRows([]);
      setError(err.message ?? t('error_generic'));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [apiFetch, t]);

  // Opening starts from a fresh selection and no filter.
  useEffect(() => {
    if (!open) return;
    setQ('');
    setSelected(new Set());
    setError(null);
    setPreview(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => load(q), 250);
    return () => clearTimeout(timer);
  }, [open, q, load]);

  if (!open) return null;

  const importable = rows.filter((r) => r.imported_template_id == null);
  const allMatchingSelected = importable.length > 0 && importable.every((r) => selected.has(r.id));

  function toggle(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleAllMatching() {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const row of importable) {
        if (allMatchingSelected) next.delete(row.id); else next.add(row.id);
      }
      return next;
    });
  }

  /** Step 1 → 2: ask for the cascade; nothing is written. */
  async function handlePreview() {
    if (previewing || importing || selected.size === 0) return;
    setPreviewing(true);
    setError(null);
    try {
      const result = await apiFetch<CascadePreview>('/training-plan-templates/import/preview', {
        method: 'POST',
        body: JSON.stringify({ baseTemplateIds: Array.from(selected) }),
      });
      setPreview(result);
    } catch (err: any) {
      setError(err.message ?? t('error_generic'));
    } finally {
      setPreviewing(false);
    }
  }

  async function handleImport() {
    if (importing || selected.size === 0) return;
    setImporting(true);
    setError(null);
    try {
      const result = await apiFetch<ImportTemplatesResult>('/training-plan-templates/import', {
        method: 'POST',
        body: JSON.stringify({ baseTemplateIds: Array.from(selected) }),
      });
      onImported(result);
    } catch (err: any) {
      // An API error keeps the modal open with the selection intact.
      setError(err.message ?? t('error_generic'));
    } finally {
      setImporting(false);
    }
  }

  const busy = importing || previewing;
  const sections = preview ? cascadeSections(preview) : null;

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 100,
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: 60,
      }}
    >
      <div style={{
        background: 'var(--gd-card-bg, #ffffff)', borderRadius: 12,
        width: '100%', maxWidth: 640, maxHeight: '80vh',
        boxShadow: '0 8px 32px rgba(0,0,0,0.2)', display: 'flex', flexDirection: 'column',
      }}>
        {sections ? (
          <>
            <div style={{ padding: '18px 22px 12px' }}>
              <h2 style={{ margin: 0, fontSize: 18 }}>{t('cascade_title')}</h2>
              <p style={{ margin: '8px 0 0', fontSize: 14, color: '#555' }}>{t('cascade_description')}</p>
            </div>
            <div style={{ overflowY: 'auto', padding: '0 22px', flex: 1 }}>
              <h3 style={cascadeHeadingStyle}>{t('cascade_workouts_heading')}</h3>
              {sections.workoutTemplates.length === 0
                ? <p style={cascadeEmptyStyle}>{t('cascade_workouts_none')}</p>
                : (
                  <ul style={cascadeListStyle}>
                    {sections.workoutTemplates.map((w) => (
                      <li key={w.id}>{w.name} — <strong>{t(w.actionKey)}</strong></li>
                    ))}
                  </ul>
                )}
              <h3 style={cascadeHeadingStyle}>{t('cascade_exercises_heading')}</h3>
              {sections.exercises.length === 0
                ? <p style={cascadeEmptyStyle}>{t('cascade_exercises_none')}</p>
                : (
                  <ul style={cascadeListStyle}>
                    {sections.exercises.map((e) => <li key={e.id}>{e.name}</li>)}
                  </ul>
                )}
            </div>
            {error && <p style={{ color: '#c0392b', margin: 0, padding: '10px 22px 0', fontSize: 14 }}>{error}</p>}
            <div style={{ ...modalActionsRowStyle, padding: '16px 22px 20px' }}>
              <button
                onClick={onCancel}
                disabled={importing}
                style={{ ...secondaryBtnStyle, opacity: importing ? 0.45 : 1, cursor: importing ? 'not-allowed' : 'pointer' }}
              >
                {t('cancel')}
              </button>
              <button
                onClick={handleImport}
                disabled={importing}
                style={{ ...primaryBtnStyle(), opacity: importing ? 0.45 : 1 }}
              >
                {importing ? t('import_importing') : t('import_confirm')}
              </button>
            </div>
          </>
        ) : (
        <>
        <div style={{ padding: '18px 22px 12px' }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('import_modal_title')}</h2>
        </div>

        <div style={{ padding: '0 22px 10px' }}>
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('filter_name')}
            aria-label={t('filter_name')}
            style={{ ...filterControlStyle, width: '100%', boxSizing: 'border-box' }}
            autoFocus
          />
        </div>

        <div style={{ padding: '0 22px 10px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={toggleAllMatching}
            disabled={importable.length === 0 || busy}
            style={{
              background: 'none', border: 'none', padding: 0, cursor: importable.length === 0 ? 'not-allowed' : 'pointer',
              color: 'var(--gd-link, var(--brand, #6c63ff))', fontSize: 13, fontWeight: 600,
              opacity: importable.length === 0 ? 0.45 : 1,
            }}
          >
            {allMatchingSelected ? t('import_clear_all_matching') : t('import_select_all_matching')}
          </button>
          <span style={{ fontSize: 13, color: '#777' }}>{t('import_available_count', { n: importable.length })}</span>
          <span style={{ fontSize: 13, color: '#777' }}>{t('import_selected_count', { n: selected.size })}</span>
        </div>

        <div style={{ overflowY: 'auto', padding: '0 22px', flex: 1 }}>
          {loading && <p style={{ color: '#888', fontSize: 14 }}>{t('loading')}</p>}
          {!loading && rows.length === 0 && <p style={{ color: '#888', fontSize: 14 }}>{t('import_empty')}</p>}
          {!loading && rows.map((row) => {
            const imported = row.imported_template_id != null;
            return (
            <label
              key={row.id}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0',
                borderBottom: '1px solid var(--gd-card-border, #eee)',
                cursor: imported ? 'default' : 'pointer',
                opacity: imported ? 0.6 : 1,
              }}
            >
              <input
                type="checkbox"
                checked={selected.has(row.id)}
                disabled={imported || busy}
                onChange={() => toggle(row.id)}
              />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 14, fontWeight: 500 }}>{row.name}</span>
                {row.description && <span style={{ display: 'block', fontSize: 12.5, color: '#888' }}>{row.description}</span>}
              </span>
              <span style={{ fontSize: 12.5, color: '#666', whiteSpace: 'nowrap' }}>{t('days_count', { n: Number(row.num_days ?? 0) })}</span>
              {imported && (
                <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 4, background: '#e8f4fd', color: '#1a6da8' }}>
                  {t('import_already_imported')}
                </span>
              )}
            </label>
            );
          })}
        </div>

        {error && <p style={{ color: '#c0392b', margin: 0, padding: '10px 22px 0', fontSize: 14 }}>{error}</p>}

        <div style={{ ...modalActionsRowStyle, padding: '16px 22px 20px' }}>
          <button
            onClick={onCancel}
            disabled={busy}
            style={{ ...secondaryBtnStyle, opacity: busy ? 0.45 : 1, cursor: busy ? 'not-allowed' : 'pointer' }}
          >
            {t('cancel')}
          </button>
          <button
            onClick={handlePreview}
            disabled={busy || selected.size === 0}
            style={{ ...primaryBtnStyle(), opacity: busy || selected.size === 0 ? 0.45 : 1 }}
          >
            {previewing ? t('cascade_analysing') : t('import_confirm')}
          </button>
        </div>
        </>
        )}
      </div>
    </div>
  );
}

const cascadeHeadingStyle: CSSProperties = {
  margin: '12px 0 6px', fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: '#666',
};
const cascadeListStyle: CSSProperties = { margin: '0 0 8px', paddingLeft: 20, fontSize: 14, lineHeight: 1.6 };
const cascadeEmptyStyle: CSSProperties = { margin: '0 0 8px', fontSize: 14, color: '#888' };
