'use client';

/**
 * #4833 stage 3 — the documents attached to an expense. `⋮ → Add document` on the expense opens the
 * form; each document's own ⋮ opens, downloads or deletes it. The files are private: each one is
 * read through the API when it is asked for, so there is no link to it.
 */
import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu } from '@/components/ContextMenu';
import { DataTable, type Column } from '@/components/DataTable';
import {
  formControlStyle, formErrorStyle, formFieldLabelStyle, formHelpTextStyle, inlineActionsRowStyle, inlineEditorStyle, inlineEditorTitleStyle,
  secondaryBtnSmall,
} from '@/components/formChrome';
import { primaryBtnSmall } from '@/components/ui';
import { useApiClient } from '@/lib/apiClient';
import { formatGymDateTime, type GymFormatSettings } from '@/lib/gymFormat';
import { formatBytes } from '@/lib/mobileBuilds';
import { useReadOnlyTitle } from '@/lib/useModuleAccess';
import {
  EXPENSE_DOCUMENT_ACCEPT, EXPENSE_DOCUMENT_MAX_MB, EXPENSE_DOCUMENT_TYPE_VALUES, canEditExpense, documentFilePath, documentFileProblem,
  type ExpenseDetail, type ExpenseDocument, type ExpenseDocumentType,
} from './expenseModel';
import type { ExpenseWrite } from './ExpensePayments';

/** Sends a file: null when it was saved, else the message to show. */
export type ExpenseUpload = (expenseId: number, type: ExpenseDocumentType, file: File) => Promise<string | null>;

/** Opens or downloads a document of an expense; answers whether it could be read. */
export function useExpenseDocumentReader() {
  const { pdfFetch } = useApiClient();
  return async function read(expenseId: number, d: Pick<ExpenseDocument, 'id' | 'file_name'>, how: 'open' | 'download'): Promise<boolean> {
    try {
      const url = URL.createObjectURL(await pdfFetch(documentFilePath(expenseId, d.id)));
      if (how === 'open') {
        window.open(url, '_blank');
        return true;
      }
      const a = document.createElement('a');
      a.href = url;
      a.download = d.file_name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    } catch {
      return false;
    }
  };
}

export function ExpenseDocuments({ expense, gymFmt, canWrite, adding, onAddingDone, write, upload }: {
  expense: ExpenseDetail;
  gymFmt: GymFormatSettings;
  canWrite: boolean;
  adding: boolean;
  onAddingDone: () => void;
  write: ExpenseWrite;
  upload: ExpenseUpload;
}) {
  const t = useTranslations('expenses_page');
  const readDocument = useExpenseDocumentReader();
  const readOnlyTitle = useReadOnlyTitle(canWrite);
  const [deleting, setDeleting] = useState<ExpenseDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function read(d: ExpenseDocument, how: 'open' | 'download') {
    setError(null);
    if (!await readDocument(expense.id, d, how)) setError(t('document_read_failed'));
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    setError(await write(`/${expense.id}/documents/${deleting.id}`, 'DELETE'));
    setBusy(false);
    setDeleting(null);
  }

  const columns: Column<ExpenseDocument>[] = [
    { header: t('document_name'), mobile: 'name', title: (d) => d.file_name, render: (d) => d.file_name },
    { header: t('document_type'), mobile: 'secondary', render: (d) => t(`document_type_${d.document_type}` as any) },
    { header: t('document_size'), mobile: 'secondary', render: (d) => formatBytes(d.size_bytes) },
    { header: t('document_added'), mobile: 'secondary', render: (d) => formatGymDateTime(d.created_at, gymFmt) },
    { header: t('document_added_by'), mobile: 'secondary', render: (d) => d.created_by ?? '—' },
    {
      header: '', mobile: 'actions', width: 48,
      render: (d) => (
        <ContextMenu
          ariaLabel={t('actions_for', { name: d.file_name })}
          items={[
            { label: t('document_open'), onClick: () => { read(d, 'open'); } },
            { label: t('document_download'), onClick: () => { read(d, 'download'); } },
            // A cancelled expense keeps its documents as they are.
            ...(canEditExpense(expense) ? [{
              kind: 'delete' as const, label: t('delete'), danger: true, disabled: !canWrite, title: readOnlyTitle,
              onClick: () => { setError(null); setDeleting(d); },
            }] : []),
          ]}
        />
      ),
    },
  ];

  return (
    <div>
      <DataTable
        columns={columns} rows={expense.documents} rowKey={(d) => d.id}
        loadingText="" emptyText={t('no_documents')} themedCellText
      />
      {error && <p role="alert" style={formErrorStyle}>{error}</p>}
      {adding && (
        <DocumentForm
          idPrefix={`expense-${expense.id}-document`} onCancel={onAddingDone}
          onSave={async (type, file) => {
            const refused = await upload(expense.id, type, file);
            if (!refused) onAddingDone();
            return refused;
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null} busy={busy} message={deleting ? t('confirm_delete_document', { name: deleting.file_name }) : ''}
        confirmLabel={t('delete')} cancelLabel={t('cancel')}
        onConfirm={confirmDelete} onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

function DocumentForm({ idPrefix, onSave, onCancel }: {
  idPrefix: string;
  onSave: (type: ExpenseDocumentType, file: File) => Promise<string | null>;
  onCancel: () => void;
}) {
  const t = useTranslations('expenses_page');
  const [file, setFile] = useState<File | null>(null);
  const [type, setType] = useState<ExpenseDocumentType>('invoice');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = documentFileProblem(file);
    if (problem || !file) { setError(t(problem as any, { max: EXPENSE_DOCUMENT_MAX_MB })); return; }
    setSaving(true);
    setError(null);
    const refused = await onSave(type, file);
    // Saved, the form is gone; refused, it keeps the file that was chosen.
    if (refused) { setError(refused); setSaving(false); }
  }

  return (
    <form onSubmit={submit} noValidate style={inlineEditorStyle}>
      <div style={inlineEditorTitleStyle}>{t('new_document')}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <label htmlFor={`${idPrefix}-file`} style={formFieldLabelStyle}>{t('label_document_file')}</label>
          <input
            id={`${idPrefix}-file`} type="file" accept={EXPENSE_DOCUMENT_ACCEPT} disabled={saving} style={formControlStyle}
            aria-describedby={`${idPrefix}-help`}
            onChange={(e) => { setFile(e.target.files?.[0] ?? null); setError(null); }}
          />
          <p id={`${idPrefix}-help`} style={{ ...formHelpTextStyle, margin: '6px 0 0' }}>{t('help_document_file', { max: EXPENSE_DOCUMENT_MAX_MB })}</p>
        </div>
        <div>
          <label htmlFor={`${idPrefix}-type`} style={formFieldLabelStyle}>{t('document_type')}</label>
          <select
            id={`${idPrefix}-type`} value={type} disabled={saving} style={formControlStyle}
            onChange={(e) => setType(e.target.value as ExpenseDocumentType)}
          >
            {EXPENSE_DOCUMENT_TYPE_VALUES.map((v) => <option key={v} value={v}>{t(`document_type_${v}` as any)}</option>)}
          </select>
        </div>
      </div>
      {error && <p role="alert" style={formErrorStyle}>{error}</p>}
      <div style={inlineActionsRowStyle}>
        <button type="button" onClick={onCancel} disabled={saving} style={secondaryBtnSmall}>{t('cancel')}</button>
        <button type="submit" disabled={saving} style={primaryBtnSmall()}>{saving ? t('uploading') : t('upload')}</button>
      </div>
    </form>
  );
}
