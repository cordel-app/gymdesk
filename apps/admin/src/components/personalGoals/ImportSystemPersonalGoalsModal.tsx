'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { primaryBtnStyle } from '@/components/ui';
import { filterControlStyle } from '@/components/FilterBar';
import { errorTextColor, modalActionsRowStyle, mutedTextColor, secondaryBtnStyle } from '@/components/formChrome';

/**
 * #1850: Import System Personal Goals — pick Base Personal Goals (the
 * `base_personal_goals` templates Cordel administers) and create them as this
 * gym's own goals in one request (`POST /personal-goals/import`). The Exercises import modal is the
 * reference: the filter is server-side (`GET /personal-goals/base?q=`), selection is
 * keyed by template id and survives a filter change, and a template the gym
 * already has is shown as imported and is not selectable. An import never
 * updates a goal the gym already has.
 */

export interface BasePersonalGoalOption {
  id: number;
  name: string;
  description: string | null;
  /** #4379: name and description in the request's (profile) language, base value as fallback. */
  display_name?: string;
  display_description?: string | null;
  imported: boolean;
  imported_personal_goal_id: number | null;
}

/** #4379: what the picker shows — the localized text the API resolved, else the base value. */
export function importGoalName(row: Pick<BasePersonalGoalOption, 'name' | 'display_name'>): string {
  return row.display_name || row.name;
}

export function importGoalDescription(
  row: Pick<BasePersonalGoalOption, 'description' | 'display_description'>,
): string | null {
  const text = row.display_description ?? row.description;
  return text && text.trim() ? text : null;
}

export interface ImportPersonalGoalsResult {
  imported: number[];
  skipped: number[];
}

interface Props {
  open: boolean;
  onCancel: () => void;
  /** Called after a successful import so the page can refresh and toast. */
  onImported: (result: ImportPersonalGoalsResult) => void;
}

export function ImportSystemPersonalGoalsModal({ open, onCancel, onImported }: Props) {
  const t = useTranslations('goal_library');
  const { apiFetch } = useApiClient();

  const [q, setQ] = useState('');
  const [rows, setRows] = useState<BasePersonalGoalOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A slow unfiltered response must not land after a faster filtered one.
  const loadSeq = useRef(0);

  const load = useCallback(async (query: string) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      const qs = params.toString();
      const result = await apiFetch<BasePersonalGoalOption[]>(`/personal-goals/base${qs ? `?${qs}` : ''}`);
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
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => load(q), 250);
    return () => clearTimeout(timer);
  }, [open, q, load]);

  if (!open) return null;

  const importable = rows.filter((r) => !r.imported);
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

  async function handleImport() {
    if (importing || selected.size === 0) return;
    setImporting(true);
    setError(null);
    try {
      const result = await apiFetch<ImportPersonalGoalsResult>('/personal-goals/import', {
        method: 'POST',
        body: JSON.stringify({ base_personal_goal_ids: Array.from(selected) }),
      });
      onImported(result);
    } catch (err: any) {
      // An API error keeps the modal open with the selection intact.
      setError(err.message ?? t('error_generic'));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget && !importing) onCancel(); }}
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
        <div style={{ padding: '18px 22px 12px' }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('import_modal_title')}</h2>
        </div>

        <p style={{ margin: 0, padding: '0 22px 10px', fontSize: 13, color: mutedTextColor }}>{t('import_note')}</p>

        <div style={{ padding: '0 22px 10px' }}>
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('search_placeholder')}
            aria-label={t('search_placeholder')}
            style={{ ...filterControlStyle, width: '100%', boxSizing: 'border-box' }}
            autoFocus
          />
        </div>

        <div style={{ padding: '0 22px 10px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={toggleAllMatching}
            disabled={importable.length === 0 || importing}
            style={{
              background: 'none', border: 'none', padding: 0, cursor: importable.length === 0 ? 'not-allowed' : 'pointer',
              color: 'var(--gd-link, var(--brand, #6c63ff))', fontSize: 13, fontWeight: 600,
              opacity: importable.length === 0 ? 0.45 : 1,
            }}
          >
            {allMatchingSelected ? t('import_clear_all_matching') : t('import_select_all_matching')}
          </button>
          <span style={{ fontSize: 13, color: mutedTextColor }}>{t('import_available_count', { n: importable.length })}</span>
          <span style={{ fontSize: 13, color: mutedTextColor }}>{t('import_selected_count', { n: selected.size })}</span>
        </div>

        <div style={{ overflowY: 'auto', padding: '0 22px', flex: 1 }}>
          {loading && <p style={{ color: mutedTextColor, fontSize: 14 }}>{t('loading')}</p>}
          {!loading && rows.length === 0 && <p style={{ color: mutedTextColor, fontSize: 14 }}>{t('import_empty')}</p>}
          {!loading && rows.map((row) => (
            <label
              key={row.id}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0',
                borderBottom: '1px solid var(--gd-card-border, #eee)',
                cursor: row.imported ? 'default' : 'pointer',
                opacity: row.imported ? 0.6 : 1,
              }}
            >
              <input
                type="checkbox"
                checked={selected.has(row.id)}
                disabled={row.imported || importing}
                onChange={() => toggle(row.id)}
              />
              <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <span style={{ fontSize: 14, fontWeight: 500 }}>{importGoalName(row)}</span>
                {importGoalDescription(row) && (
                  <span style={{ fontSize: 12, color: mutedTextColor }}>{importGoalDescription(row)}</span>
                )}
              </span>
              {row.imported && (
                <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 4, background: 'color-mix(in srgb, var(--gd-status-info, #1a6da8) 12%, var(--gd-card-bg, #ffffff))', color: 'var(--gd-status-info, #1a6da8)' }}>
                  {t('import_already_imported')}
                </span>
              )}
            </label>
          ))}
        </div>

        {error && <p style={{ color: errorTextColor, margin: 0, padding: '10px 22px 0', fontSize: 14 }}>{error}</p>}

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
            disabled={importing || selected.size === 0}
            style={{ ...primaryBtnStyle(), opacity: importing || selected.size === 0 ? 0.45 : 1 }}
          >
            {importing ? t('import_importing') : t('import_confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
