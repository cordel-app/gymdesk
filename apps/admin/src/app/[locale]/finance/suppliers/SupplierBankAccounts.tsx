'use client';

/**
 * #4828 stage 4 — the bank accounts of an expanded Supplier. *Add bank account*, beside the section's
 * title, opens a new one (#4857); each account's own ⋮ verifies, reveals, edits and deletes it. A revealed IBAN
 * lives only in the open dialog's state, which is emptied after a minute.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CardSection } from '@/components/CardSection';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { CrudModal } from '@/components/CrudModal';
import { DataTable, type Column } from '@/components/DataTable';
import { DetailsModalField, detailsModalGridStyle } from '@/components/DetailsModalFields';
import { StatusBadge } from '@/components/StatusBadge';
import { useToast } from '@/components/Toast';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import {
  formCheckboxLabelStyle, formControlStyle, formErrorStyle, formFieldLabelStyle, formHelpTextStyle, inlineActionsRowStyle,
  inlineEditorStyle, inlineEditorTitleStyle, secondaryBtnSmall, themedCheckboxStyle,
} from '@/components/formChrome';
import { listNameBadgeStyle } from '@/components/listChrome';
import { primaryBtnSmall, readOnlyStyle } from '@/components/ui';
import { useGym } from '@/context/GymContext';
import { useApiClient } from '@/lib/apiClient';
import { formatGymDateTime, type GymFormatSettings } from '@/lib/gymFormat';
import { useReadOnlyTitle } from '@/lib/useModuleAccess';
import { IbanInput } from './IbanInput';
import {
  bankAccountForm, bankAccountPayload, canRevealIban, groupedIban, maskedIban, type BankAccountFormValues, type SupplierBankAccount,
} from './supplierBankAccount';

const NOTES_MAX = 500;
const REVEAL_MS = 60_000;

export function SupplierBankAccounts({ supplierId, gymFmt, canWrite }: {
  supplierId: number;
  gymFmt: GymFormatSettings;
  canWrite: boolean;
}) {
  const t = useTranslations('suppliers_page');
  const { apiFetch } = useApiClient();
  const { activeGym } = useGym();
  const { toast } = useToast();
  const readOnlyTitle = useReadOnlyTitle(canWrite);
  const canReveal = canRevealIban(activeGym);

  const [accounts, setAccounts] = useState<SupplierBankAccount[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<SupplierBankAccount | null>(null);
  const [verifying, setVerifying] = useState<SupplierBankAccount | null>(null);
  const [details, setDetails] = useState<SupplierBankAccount | null>(null);
  const [deleting, setDeleting] = useState<SupplierBankAccount | null>(null);
  const [revealed, setRevealed] = useState<{ title: string; iban: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const path = `/suppliers/${supplierId}/bank-accounts`;

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      setAccounts((await apiFetch<{ items: SupplierBankAccount[] }>(path)).items);
    } catch { setLoadError(true); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!revealed) return undefined;
    const timer = setTimeout(() => setRevealed(null), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [revealed]);

  async function save(values: BankAccountFormValues, account: SupplierBankAccount | null) {
    await apiFetch(account ? `${path}/${account.id}` : path, {
      method: account ? 'PUT' : 'POST', body: JSON.stringify(bankAccountPayload(values)),
    });
    if (account) setEditing(null);
    else setAdding(false);
    await load();
  }

  async function reveal(account: SupplierBankAccount) {
    if (busy) return;
    setBusy(true);
    try {
      const answer = await apiFetch<{ iban: string; account: SupplierBankAccount }>(`${path}/${account.id}/reveal`, { method: 'POST' });
      setRevealed({ title: answer.account.account_holder, iban: answer.iban });
      setAccounts((list) => list && list.map((a) => (a.id === account.id ? answer.account : a)));
    } catch (err: any) {
      toast(err?.message ?? t('error_generic'));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    try {
      await apiFetch(`${path}/${deleting.id}`, { method: 'DELETE' });
      if (editing?.id === deleting.id) setEditing(null);
      await load();
    } catch (err: any) {
      toast(err?.message ?? t('error_generic'));
    } finally {
      setDeleting(null);
      setBusy(false);
    }
  }

  const dateTime = (v: string | null) => (v ? formatGymDateTime(v, gymFmt) : '—');
  const verificationLabel = (a: SupplierBankAccount) => t(a.verification_status === 'verified' ? 'bank_verified' : 'bank_not_verified');

  function menuItems(account: SupplierBankAccount): ContextMenuItem[] {
    const write = { disabled: !canWrite, title: readOnlyTitle };
    return [
      { kind: 'edit' as const, label: t('edit'), onClick: () => { setAdding(false); setEditing(account); }, ...write },
      { label: t('bank_verify'), onClick: () => setVerifying(account), ...write },
      { label: t('bank_view'), onClick: () => reveal(account), disabled: !canReveal, title: canReveal ? undefined : t('bank_view_denied') },
      { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(account), danger: true, ...write },
      { kind: 'details' as const, label: t('details'), onClick: () => setDetails(account) },
    ];
  }

  const columns: Column<SupplierBankAccount>[] = [
    {
      header: t('bank_account'), mobile: 'name', title: (a) => maskedIban(a),
      render: (a) => (
        <span style={{ whiteSpace: 'nowrap' }}>
          {maskedIban(a)}{a.is_primary && <span style={{ ...listNameBadgeStyle }}>{t('bank_primary')}</span>}
        </span>
      ),
    },
    { header: t('col_created_at'), mobile: 'secondary', render: (a) => dateTime(a.created_at) },
    { header: t('col_created_by'), mobile: 'secondary', render: (a) => a.created_by ?? '—' },
    {
      header: t('bank_verification'), mobile: 'keep',
      render: (a) => <StatusBadge themed status={a.verification_status} label={verificationLabel(a)} />,
    },
    {
      header: '', mobile: 'actions', width: 48,
      render: (a) => <ContextMenu ariaLabel={t('bank_actions', { iban: maskedIban(a) })} items={menuItems(a)} />,
    },
  ];

  return (
    <CardSection
      label={t('bank_accounts')}
      action={(
        <button
          type="button" onClick={() => { setEditing(null); setAdding(true); }}
          disabled={!canWrite || !accounts || adding} title={readOnlyTitle}
          style={readOnlyStyle(primaryBtnSmall(), !canWrite)}
        >
          {t('add_bank_account')}
        </button>
      )}
    >
      {loadError ? (
        <div>
          <div role="alert" style={formErrorStyle}>{t('bank_load_error')}</div>
          <button type="button" style={{ ...secondaryBtnSmall, marginTop: 10 }} onClick={load}>{t('retry')}</button>
        </div>
      ) : (
        <DataTable
          columns={columns} rows={accounts ?? []} rowKey={(a) => a.id} loading={!accounts}
          loadingText={t('loading')} emptyText={t('bank_empty')} themedCellText
        />
      )}

      {adding && accounts ? (
        <BankAccountForm
          key="new" account={null} first={accounts.length === 0} onSave={(v) => save(v, null)} onCancel={() => setAdding(false)}
          idPrefix={`supplier-${supplierId}-account-new`}
        />
      ) : editing && (
        <BankAccountForm
          key={editing.id} account={editing} first={false} onSave={(v) => save(v, editing)} onCancel={() => setEditing(null)}
          idPrefix={`supplier-${supplierId}-account-${editing.id}`}
        />
      )}

      {verifying && (
        <VerifyModal
          account={verifying}
          onClose={() => setVerifying(null)}
          onVerify={async (iban) => {
            const result = await apiFetch<SupplierBankAccount>(`${path}/${verifying.id}/verify`, { method: 'POST', body: JSON.stringify({ iban }) });
            setVerifying(null);
            toast(t(result.verification_status === 'verified' ? 'bank_verify_ok' : 'bank_verify_failed'),
              result.verification_status === 'verified' ? 'success' : 'error');
            await load();
          }}
        />
      )}

      <CrudModal
        open={!!revealed} title={revealed?.title ?? ''} hideSave cancelLabel={t('close')} saveLabel=""
        onCancel={() => setRevealed(null)} onSave={() => {}}
      >
        {revealed && (
          <>
            <DetailsModalField label={t('bank_iban')} value={groupedIban(revealed.iban)} />
            <p style={formHelpTextStyle}>{t('bank_view_note')}</p>
          </>
        )}
      </CrudModal>

      <CrudModal
        open={!!details} title={details?.account_holder ?? ''} hideSave cancelLabel={t('close')} saveLabel=""
        onCancel={() => setDetails(null)} onSave={() => {}}
        extraFooter={<ViewAuditLogButton entityType="supplier_bank_account" entityId={details?.id} onNavigate={() => setDetails(null)} />}
      >
        {details && (
          <div style={detailsModalGridStyle}>
            <DetailsModalField label="ID" value={String(details.id)} />
            <DetailsModalField label={t('bank_iban')} value={maskedIban(details)} />
            <DetailsModalField label={t('bank_bic')} value={details.bic ?? '—'} />
            <DetailsModalField label={t('bank_primary')} value={t(details.is_primary ? 'yes' : 'no')} />
            <DetailsModalField
              label={t('bank_verification')}
              value={details.verification_status === 'failed' ? t('bank_check_failed') : verificationLabel(details)}
            />
            <DetailsModalField label={t('bank_checked_at')} value={dateTime(details.verification_checked_at)} />
            <DetailsModalField label={t('bank_checked_by')} value={details.verification_checked_by ?? '—'} />
            <DetailsModalField label={t('bank_viewed_at')} value={dateTime(details.last_viewed_at)} />
            <DetailsModalField label={t('bank_viewed_by')} value={details.last_viewed_by ?? '—'} />
            <DetailsModalField label={t('col_created_at')} value={dateTime(details.created_at)} />
            <DetailsModalField label={t('col_created_by')} value={details.created_by ?? '—'} />
            <DetailsModalField label={t('modified_at')} value={dateTime(details.modified_at)} />
            <DetailsModalField label={t('modified_by')} value={details.modified_by ?? '—'} />
            <div style={{ gridColumn: '1 / -1' }}>
              <DetailsModalField label={t('label_notes')} value={details.notes ?? '—'} />
            </div>
          </div>
        )}
      </CrudModal>

      <ConfirmDialog
        open={!!deleting} busy={busy}
        message={t('bank_confirm_delete', { iban: deleting ? maskedIban(deleting) : '' })}
        confirmLabel={t('bank_delete_confirm')} cancelLabel={t('cancel')}
        onConfirm={confirmDelete} onCancel={() => setDeleting(null)}
      />
    </CardSection>
  );
}

function BankAccountForm({ account, first, idPrefix, onSave, onCancel }: {
  account: SupplierBankAccount | null;
  /** The supplier's first account starts as its primary one. */
  first: boolean;
  idPrefix: string;
  /** Rejects when the server refuses: the form stays open with what was typed. */
  onSave: (values: BankAccountFormValues) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('suppliers_page');
  const [form, setForm] = useState(() => bankAccountForm(account, first));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<BankAccountFormValues>) => setForm((f) => ({ ...f, ...patch }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!form.account_holder.trim() || (!account && !form.iban.trim())) { setError(t('bank_error_required')); return; }
    setSaving(true);
    setError(null);
    try {
      await onSave(form);
    } catch (err: any) {
      setError(err?.message ?? t('error_generic'));
      setSaving(false);
    }
  }

  const text = (key: 'account_holder' | 'bic', label: string, maxLength: number) => (
    <div>
      <label htmlFor={`${idPrefix}-${key}`} style={formFieldLabelStyle}>{label}</label>
      <input
        id={`${idPrefix}-${key}`} value={form[key]} maxLength={maxLength} disabled={saving}
        autoFocus={key === 'account_holder'} autoComplete="off" spellCheck={false}
        onChange={(e) => set({ [key]: e.target.value })} style={formControlStyle}
      />
    </div>
  );

  return (
    <form onSubmit={submit} noValidate style={inlineEditorStyle}>
      <div style={inlineEditorTitleStyle}>{t(account ? 'bank_edit' : 'bank_new')}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))', gap: 12 }}>
        {text('account_holder', `${t('bank_holder')} *`, 255)}
        {text('bic', t('bank_bic'), 20)}
        <div style={{ gridColumn: '1 / -1' }}>
          <IbanInput
            id={`${idPrefix}-iban`} label={account ? t('bank_iban') : `${t('bank_iban')} *`} disabled={saving}
            help={account ? t('bank_iban_keep', { iban: maskedIban(account) }) : undefined} onChange={(iban) => set({ iban })}
          />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <label htmlFor={`${idPrefix}-notes`} style={formFieldLabelStyle}>{t('label_notes')}</label>
          <textarea
            id={`${idPrefix}-notes`} rows={2} value={form.notes} maxLength={NOTES_MAX} disabled={saving}
            onChange={(e) => set({ notes: e.target.value })} style={{ ...formControlStyle, resize: 'vertical' }}
          />
        </div>
      </div>
      <label style={{ ...formCheckboxLabelStyle, marginTop: 12 }}>
        <input
          type="checkbox" checked={form.is_primary} disabled={saving} style={themedCheckboxStyle}
          onChange={(e) => set({ is_primary: e.target.checked })}
        />
        {t('bank_primary_hint')}
      </label>
      {error && <p role="alert" style={formErrorStyle}>{error}</p>}
      <div style={inlineActionsRowStyle}>
        <button type="button" onClick={onCancel} disabled={saving} style={secondaryBtnSmall}>{t('cancel')}</button>
        <button type="submit" disabled={saving} style={primaryBtnSmall()}>{t(saving ? 'saving' : 'save')}</button>
      </div>
    </form>
  );
}

function VerifyModal({ account, onVerify, onClose }: {
  account: SupplierBankAccount;
  onVerify: (iban: string) => Promise<void>;
  onClose: () => void;
}) {
  const t = useTranslations('suppliers_page');
  const [iban, setIban] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = `verify-account-${account.id}`;

  async function submit() {
    if (!iban.trim()) { setError(t('bank_error_iban')); return; }
    setSaving(true);
    setError(null);
    try {
      await onVerify(iban);
    } catch (err: any) {
      setError(err?.message ?? t('error_generic'));
      setSaving(false);
    }
  }

  return (
    <CrudModal
      open title={t('bank_verify_title', { iban: maskedIban(account) })} error={error} saving={saving}
      cancelLabel={t('cancel')} saveLabel={t('bank_verify')} onCancel={onClose} onSave={submit}
    >
      <p style={{ ...formHelpTextStyle, marginTop: 0 }}>{t('bank_verify_help')}</p>
      <IbanInput id={id} label={t('bank_iban')} autoFocus disabled={saving} onChange={setIban} onEnter={submit} />
    </CrudModal>
  );
}
