'use client';

/**
 * #4833 stage 2 — the gym's own list of expense categories, opened from the Expenses page. One an
 * expense uses cannot be deleted (the API refuses): it is made inactive instead.
 */
import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu } from '@/components/ContextMenu';
import { DataTable, type Column } from '@/components/DataTable';
import { StatusBadge } from '@/components/StatusBadge';
import {
  dashedAddBtnStyle, formControlStyle, formErrorStyle, formFieldLabelStyle, inlineActionsRowStyle, inlineEditorStyle,
  innerCardStyle, secondaryBtnSmall,
} from '@/components/formChrome';
import { CardSectionHeader } from '@/components/CardSectionHeader';
import { primaryBtnSmall, readOnlyStyle } from '@/components/ui';
import { useReadOnlyTitle } from '@/lib/useModuleAccess';
import type { ExpenseWrite } from './ExpensePayments';
import type { ExpenseCategory } from './expenseModel';

export function ExpenseCategoriesPanel({ categories, canWrite, write, onClose }: {
  categories: readonly ExpenseCategory[];
  canWrite: boolean;
  /** Writes to `/expense-categories` and reads the list again. */
  write: ExpenseWrite;
  onClose: () => void;
}) {
  const t = useTranslations('expenses_page');
  const tStatus = useTranslations('status');
  const readOnlyTitle = useReadOnlyTitle(canWrite);
  /** The category being named: `'new'` for one being added. */
  const [editing, setEditing] = useState<ExpenseCategory | 'new' | null>(null);
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState<ExpenseCategory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function open(target: ExpenseCategory | 'new') {
    setError(null);
    setName(target === 'new' ? '' : target.name);
    setEditing(target);
  }
  async function run(path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    const refused = await write(path, method, body);
    setError(refused);
    setBusy(false);
    return !refused;
  }
  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) { setError(t('error_category_name')); return; }
    const body = { name: name.trim() };
    if (editing === 'new' ? await run('', 'POST', body) : await run(`/${editing!.id}`, 'PUT', body)) setEditing(null);
  }

  const columns: Column<ExpenseCategory>[] = [
    { header: t('category_name'), mobile: 'name', title: (c) => c.name, render: (c) => c.name },
    { header: t('category_status'), mobile: 'keep', render: (c) => <StatusBadge themed status={c.status} label={tStatus(c.status)} /> },
    {
      header: '', mobile: 'actions', width: 48,
      render: (c) => (
        <ContextMenu
          ariaLabel={t('actions_for', { name: c.name })}
          items={[
            { kind: 'edit' as const, label: t('edit'), onClick: () => open(c), disabled: !canWrite, title: readOnlyTitle },
            {
              label: t(c.status === 'active' ? 'deactivate' : 'activate'), danger: c.status === 'active',
              onClick: () => { run(`/${c.id}`, 'PUT', { status: c.status === 'active' ? 'inactive' : 'active' }); },
              disabled: !canWrite || busy, title: readOnlyTitle,
            },
            {
              kind: 'delete' as const, label: t('delete'), danger: true, onClick: () => { setError(null); setDeleting(c); },
              disabled: !canWrite, title: readOnlyTitle,
            },
          ]}
        />
      ),
    },
  ];

  return (
    <div style={{ ...innerCardStyle, padding: 16, marginBottom: 16 }}>
      <CardSectionHeader
        title={t('categories')}
        actions={<button type="button" onClick={onClose} style={secondaryBtnSmall}>{t('close')}</button>}
      />
      <DataTable columns={columns} rows={[...categories]} rowKey={(c) => c.id} loadingText="" emptyText={t('no_categories')} themedCellText />
      {editing ? (
        <form onSubmit={saveName} noValidate style={{ ...inlineEditorStyle, maxWidth: 420 }}>
          <label htmlFor="expense-category-name" style={formFieldLabelStyle}>{t('category_name')}</label>
          <input
            key={editing === 'new' ? 'new' : editing.id} id="expense-category-name" value={name} maxLength={100} autoFocus
            onChange={(e) => setName(e.target.value)} style={formControlStyle}
          />
          <div style={inlineActionsRowStyle}>
            <button type="button" onClick={() => { setEditing(null); setError(null); }} disabled={busy} style={secondaryBtnSmall}>{t('cancel')}</button>
            <button type="submit" disabled={busy} style={primaryBtnSmall()}>{t('save')}</button>
          </div>
        </form>
      ) : (
        <button
          type="button" onClick={() => open('new')} disabled={!canWrite} title={readOnlyTitle}
          style={{ ...readOnlyStyle(dashedAddBtnStyle, !canWrite), marginTop: 10 }}
        >
          {t('add_category')}
        </button>
      )}
      {error && <p role="alert" style={formErrorStyle}>{error}</p>}
      <ConfirmDialog
        open={deleting !== null} busy={busy} message={t('confirm_delete_category', { name: deleting?.name ?? '' })}
        confirmLabel={t('delete')} cancelLabel={t('cancel')}
        onConfirm={async () => { await run(`/${deleting!.id}`, 'DELETE'); setDeleting(null); }}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
