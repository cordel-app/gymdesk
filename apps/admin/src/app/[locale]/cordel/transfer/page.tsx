'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { apiErrorMessage, useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { cardSurfaceStyle, primaryActionColors, primaryBtnStyle } from '@/components/ui';
import {
  alertTextColor,
  cardHintStyle,
  formErrorStyle,
  secondaryBtnStyle,
} from '@/components/formChrome';
import {
  imageSlotsToRemove,
  type ArchiveEntity,
  type ArchiveProblem,
  type CollectedEntity,
  type ExportRecord,
  type TransferItem,
  archiveFileName,
  buildArchive,
  imageExtensionFromUrl,
  imageSlotsToCollect,
  importPayload,
  progressPercent,
  readArchive,
  stepsForEntities,
  stepsForExport,
  pruneSelection,
  thumbnailSlotsToCollect,
  transferItems,
  transferTypeLabelKey,
} from '@/lib/entityTransfer';
import { TransferItemSelection } from '@/components/transfer/TransferItemSelection';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import {
  TransferCancelled,
  type TransferJobContext,
  cancelTransferJob,
  clearTransferJob,
  getTransferJob,
  startTransferJob,
  subscribeTransferJob,
} from '@/lib/transferJob';

/**
 * #2952 — Cordel → Export / Import. The selected items of one entity type are
 * exported into a ZIP (one JSON per entity plus its images) or imported from one:
 * each entity is created or updated by its slug through `/platform/transfer`, one
 * at a time, so the progress bar moves as they are processed and a failed entity
 * never stops the rest. What the archive holds and how it is read is
 * `lib/entityTransfer.ts`.
 *
 * #4029: one type at a time (a dropdown), and the items are chosen inline — the
 * export lists the type's export records (for Exercises, the Base Exercises
 * only), the import lists the chosen archive's entities of that type — through
 * `TransferItemSelection`. Exporting every type in one operation is gone.
 */
type TransferMode = 'export' | 'import';
export default function CordelTransferPage() {
  const t = useTranslations('transfer');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch, pdfFetch, uploadFetch } = useApiClient();
  const { isSuperadmin, loading: gymLoading } = useGym();

  const [types, setTypes] = useState<string[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [type, setType] = useState('');
  const [mode, setMode] = useState<TransferMode>('export');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Export: the chosen type's items, read from the API.
  const [exportItems, setExportItems] = useState<TransferItem[]>([]);
  const [exportLoading, setExportLoading] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  // Import: the chosen archive, read for the chosen type.
  const [file, setFile] = useState<File | null>(null);
  const [archive, setArchive] = useState<{ entities: ArchiveEntity[]; problems: ArchiveProblem[] } | null>(null);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const job = useSyncExternalStore(subscribeTransferJob, getTransferJob, () => null);
  const fileInput = useRef<HTMLInputElement>(null);
  const loadSeq = useRef(0);

  useEffect(() => {
    if (!gymLoading && !isSuperadmin) router.replace(`/${locale}`);
  }, [gymLoading, isSuperadmin]);

  useEffect(() => {
    if (gymLoading || !isSuperadmin) return;
    (async () => {
      try {
        const res = (await apiFetch('/platform/transfer/types')) as { types: string[] };
        setTypes(res.types);
      } catch {
        setLoadError(true);
      }
    })();
  }, [gymLoading, isSuperadmin]);

  // Switching the type or the operation starts from an empty selection.
  useEffect(() => { setSelected(new Set()); }, [type, mode]);

  // Export: the type's items, re-read whenever the type is chosen.
  useEffect(() => {
    if (mode !== 'export' || !type) { setExportItems([]); setExportError(null); return; }
    const seq = ++loadSeq.current;
    setExportLoading(true);
    setExportError(null);
    (async () => {
      try {
        const res = (await apiFetch(`/platform/transfer/${type}`)) as { entities: ExportRecord[] };
        if (seq !== loadSeq.current) return;
        setExportItems(transferItems(res.entities));
      } catch (err: any) {
        if (seq !== loadSeq.current) return;
        setExportItems([]);
        setExportError(apiErrorMessage(err) ?? t('unknown_error'));
      } finally {
        if (seq === loadSeq.current) setExportLoading(false);
      }
    })();
  }, [mode, type]);

  // Import: the archive's entities of the chosen type.
  useEffect(() => {
    if (mode !== 'import' || !type || !file) { setArchive(null); return; }
    let cancelled = false;
    setArchiveLoading(true);
    (async () => {
      const read = readArchive(new Uint8Array(await file.arrayBuffer()), [type]);
      if (cancelled) return;
      setArchive(read);
      setArchiveLoading(false);
    })().catch(() => {
      if (cancelled) return;
      setArchive({ entities: [], problems: [{ path: file.name, message: 'not_a_zip' }] });
      setArchiveLoading(false);
    });
    return () => { cancelled = true; };
  }, [mode, type, file]);

  const importItems = useMemo(() => transferItems(archive?.entities ?? []), [archive]);
  const items = mode === 'export' ? exportItems : importItems;

  // A reloaded list or another archive keeps only the selection it still holds.
  useEffect(() => {
    setSelected((prev) => (prev.size ? pruneSelection(items, prev) : prev));
  }, [items]);

  if (gymLoading || !isSuperadmin) return null;

  const busy = job !== null && !job.finished;

  function typeLabel(value: string): string {
    const key = transferTypeLabelKey(value);
    return key ? t(key) : value;
  }

  // The runners below only report through `ctx`; they are held by the job store,
  // not by this component, so they keep going after the page is left (#2952).
  async function runExport(ctx: TransferJobContext, exportType: string, slugs: Set<string>) {
    const chosenTypes = [exportType];
    try {
      // Re-read at export time so the archive carries the current content; only
      // the selected items are kept.
      const res = (await ctx.guard(apiFetch(`/platform/transfer/${exportType}`))) as { entities: ExportRecord[] };
      const lists = [{ type: exportType, records: res.entities.filter((r) => slugs.has(r.slug)) }];
      ctx.setTotal(lists.reduce((n, l) => n + stepsForExport(l.records), 0));

      const collected: CollectedEntity[] = [];
      for (const { type, records } of lists) {
        for (const record of records) {
          const entity: CollectedEntity = { type, record, images: {} };
          let failure: string | null = null;
          ctx.advance();
          for (const { slot, url } of imageSlotsToCollect(record)) {
            if (failure) { ctx.advance(); continue; }
            try {
              const blob = await ctx.guard(pdfFetch(`/platform/transfer/object?url=${encodeURIComponent(url)}`));
              entity.images[slot] = { bytes: new Uint8Array(await ctx.guard(blob.arrayBuffer())), extension: imageExtensionFromUrl(url) };
            } catch (err: any) {
              if (err instanceof TransferCancelled) throw err;
              failure = t('image_failed', { slot, message: apiErrorMessage(err) ?? t('unknown_error') });
            }
            ctx.advance();
          }
          for (const { slot, url } of thumbnailSlotsToCollect(record)) {
            if (failure) { ctx.advance(); continue; }
            try {
              const blob = await ctx.guard(pdfFetch(`/platform/transfer/object?url=${encodeURIComponent(url)}`));
              (entity.thumbnails ??= {})[slot] = { bytes: new Uint8Array(await ctx.guard(blob.arrayBuffer())), extension: imageExtensionFromUrl(url) };
            } catch (err: any) {
              if (err instanceof TransferCancelled) throw err;
              failure = t('image_failed', { slot: `${slot}-thumbnail`, message: apiErrorMessage(err) ?? t('unknown_error') });
            }
            ctx.advance();
          }
          // An entity whose image could not be read is left out of the archive, so
          // an import of it can never strip an image the source still holds.
          if (!failure) collected.push(entity);
          ctx.record({ type, slug: record.slug, error: failure });
        }
      }

      const zip = buildArchive(chosenTypes, collected, new Date());
      const url = URL.createObjectURL(new Blob([zip.slice()], { type: 'application/zip' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = archiveFileName(new Date());
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err: any) {
      if (err instanceof TransferCancelled) throw err;
      ctx.setError(apiErrorMessage(err) ?? t('unknown_error'));
    }
  }

  async function importEntity(ctx: TransferJobContext, entity: ArchiveEntity): Promise<string | null> {
    const slots = Object.keys(entity.images);
    const removals = imageSlotsToRemove(entity);
    try {
      await ctx.guard(apiFetch(`/platform/transfer/${entity.type}`, { method: 'POST', body: JSON.stringify(importPayload(entity)) }));
    } catch (err: any) {
      if (err instanceof TransferCancelled) throw err;
      ctx.advance(1 + slots.length + removals.length);
      return apiErrorMessage(err) ?? t('unknown_error');
    }
    ctx.advance();
    let failure: string | null = null;
    for (const slot of slots) {
      if (failure) { ctx.advance(); continue; }
      const image = entity.images[slot];
      try {
        await ctx.guard(uploadFetch(
          `/platform/transfer/${entity.type}/${encodeURIComponent(entity.slug)}/image/${encodeURIComponent(slot)}`,
          new Blob([image.bytes.slice()], { type: image.mime }),
        ));
      } catch (err: any) {
        if (err instanceof TransferCancelled) throw err;
        failure = t('image_failed', { slot, message: apiErrorMessage(err) ?? t('unknown_error') });
      }
      ctx.advance();
    }
    // #3917: an image the archive lists as empty is removed from the destination.
    for (const slot of removals) {
      if (failure) { ctx.advance(); continue; }
      try {
        await ctx.guard(apiFetch(
          `/platform/transfer/${entity.type}/${encodeURIComponent(entity.slug)}/image/${encodeURIComponent(slot)}`,
          { method: 'DELETE' },
        ));
      } catch (err: any) {
        if (err instanceof TransferCancelled) throw err;
        failure = t('image_failed', { slot, message: apiErrorMessage(err) ?? t('unknown_error') });
      }
      ctx.advance();
    }
    return failure;
  }

  async function runImport(ctx: TransferJobContext, entities: ArchiveEntity[], problems: ArchiveProblem[]) {
    try {
      ctx.setTotal(stepsForEntities(entities));
      for (const problem of problems) {
        ctx.record({ type: '', slug: problem.path, error: t(`archive_${problem.message}`) });
      }
      for (const entity of entities) {
        const failure = await importEntity(ctx, entity);
        ctx.record({ type: entity.type, slug: entity.slug, error: failure });
      }
    } catch (err: any) {
      if (err instanceof TransferCancelled) throw err;
      ctx.setError(apiErrorMessage(err) ?? t('unknown_error'));
    }
  }

  function startExport() {
    if (!type || !selected.size) return;
    const slugs = new Set(selected);
    const exportType = type;
    startTransferJob('export', (ctx) => runExport(ctx, exportType, slugs));
  }

  function startImport() {
    if (!type || !archive || !selected.size) return;
    const entities = archive.entities.filter((e) => selected.has(e.slug));
    const problems = archive.problems;
    startTransferJob('import', (ctx) => runImport(ctx, entities, problems));
  }

  const progress = job;
  const summary = job?.summary ?? null;
  const error = job?.error ?? null;
  const percent = progress ? (progress.finished && !progress.cancelled ? 100 : progressPercent(progress.done, progress.total)) : 0;

  return (
    <div>
      <h1 style={{ margin: '0 0 6px' }}>{t('title')}</h1>
      <p style={{ margin: '0 0 16px', color: '#666', maxWidth: 720 }}>{t('intro')}</p>

      {progress && (
        <div style={{ ...cardSurfaceStyle, padding: 16, marginBottom: 16 }} aria-live="polite">
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 14 }}>
            <span>
              {progress.cancelled
                ? t('cancelled')
                : progress.finished
                  ? t(progress.operation === 'export' ? 'export_finished' : 'import_finished')
                  : t(progress.operation === 'export' ? 'exporting' : 'importing')}
            </span>
            <span>{percent}%</span>
          </div>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-label={t(progress.operation === 'export' ? 'exporting' : 'importing')}
            style={{ height: 8, borderRadius: 4, background: 'var(--gd-input-border, #d1d5db)', overflow: 'hidden' }}
          >
            <div style={{ width: `${percent}%`, height: '100%', background: primaryActionColors.background, transition: 'width 0.2s' }} />
          </div>
          {summary && (
            <div style={{ marginTop: 12, fontSize: 14 }}>
              <div>
                {t('summary_total', { count: summary.total })}
                {' · '}
                <span>{t('summary_succeeded', { count: summary.succeeded })}</span>
                {' · '}
                <span style={summary.failed ? { color: alertTextColor, fontWeight: 600 } : undefined}>
                  {t('summary_failed', { count: summary.failed })}
                </span>
              </div>
              {summary.failures.length > 0 && (
                <ul style={{ margin: '8px 0 0', paddingLeft: 20, color: alertTextColor }}>
                  {summary.failures.map((f, i) => (
                    <li key={`${f.type}-${f.slug}-${i}`}>
                      <strong>{f.type ? `${typeLabel(f.type)} · ${f.slug}` : f.slug}</strong>: {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {error && <div style={{ ...formErrorStyle, marginTop: 8 }}>{error}</div>}
          <div style={{ marginTop: 12 }}>
            {!progress.finished ? (
              <button type="button" style={secondaryBtnStyle} disabled={progress.cancelled} onClick={cancelTransferJob}>
                {t('cancel_process')}
              </button>
            ) : (
              <button type="button" style={secondaryBtnStyle} onClick={clearTransferJob}>
                {t('dismiss')}
              </button>
            )}
          </div>
          {!progress.finished && <p style={{ ...cardHintStyle, margin: '8px 0 0' }}>{t('background_hint')}</p>}
        </div>
      )}

      {/* #4064: the selector, the action and the items sit directly in the
          page's main area, not inside an Export-specific card. */}
      <div>
        {loadError && <div style={formErrorStyle}>{t('load_failed')}</div>}
        <FilterBar>
          <FilterField label={t('entity_type')} htmlFor="transfer-entity-type">
            <select
              id="transfer-entity-type"
              value={type}
              disabled={busy || !types}
              onChange={(e) => setType(e.target.value)}
              style={{ ...filterControlStyle, minWidth: 220 }}
            >
              <option value="">{t('choose_entity_type')}</option>
              {(types ?? []).map((value) => (
                <option key={value} value={value}>{typeLabel(value)}</option>
              ))}
            </select>
          </FilterField>
          <FilterField label={t('operation')} htmlFor="transfer-operation">
            <select
              id="transfer-operation"
              value={mode}
              disabled={busy}
              onChange={(e) => setMode(e.target.value as TransferMode)}
              style={filterControlStyle}
            >
              <option value="export">{t('export')}</option>
              <option value="import">{t('import')}</option>
            </select>
          </FilterField>
          {/* #4064: the action sits in the page's toolbar, beside Operation. */}
          {type && mode === 'export' && (
            <button
              type="button"
              style={{ ...primaryBtnStyle(), opacity: busy || !selected.size ? 0.5 : 1 }}
              disabled={busy || !selected.size}
              onClick={startExport}
            >
              {t('export_selected', { count: selected.size })}
            </button>
          )}
          {type && mode === 'import' && (
            <button
              type="button"
              style={{ ...primaryBtnStyle(), opacity: busy || !archive || !selected.size ? 0.5 : 1 }}
              disabled={busy || !archive || !selected.size}
              onClick={startImport}
            >
              {t('import_selected', { count: selected.size })}
            </button>
          )}
        </FilterBar>

        {!type && <p style={{ ...cardHintStyle, margin: 0 }}>{t('choose_entity_type_hint')}</p>}

        {type && mode === 'import' && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 12 }}>
            <input
              ref={fileInput}
              type="file"
              accept=".zip,application/zip"
              style={{ display: 'none' }}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <button type="button" style={secondaryBtnStyle} disabled={busy} onClick={() => fileInput.current?.click()}>
              {t('choose_file')}
            </button>
            <span style={{ fontSize: 13, color: '#666' }}>{file ? file.name : t('no_file')}</span>
          </div>
        )}

        {type && mode === 'export' && exportError && <div style={formErrorStyle}>{exportError}</div>}
        {type && mode === 'import' && archive && archive.problems.length > 0 && (
          <p style={{ ...cardHintStyle, margin: '0 0 12px', color: alertTextColor }}>
            {t('archive_problems', { count: archive.problems.length })}
          </p>
        )}

        {type && (mode === 'export' || file) && (
          <TransferItemSelection
            key={`${mode}-${type}`}
            items={items}
            selected={selected}
            onChange={setSelected}
            disabled={busy}
            loading={mode === 'export' ? exportLoading : archiveLoading}
            emptyText={t(mode === 'export' ? 'no_items_export' : 'no_items_import')}
          />
        )}
      </div>
    </div>
  );
}
