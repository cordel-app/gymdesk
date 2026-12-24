'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateOnly, formatGymDateTime, type GymFormatSettings } from '@/lib/gymFormat';
import { CrudModal } from '@/components/CrudModal';
import { CommunicationIcon } from '@/components/communicationIcons';
import { CommunicationIconPicker } from '@/components/CommunicationIconPicker';
import { DetailsModalField, detailsModalGridStyle } from '@/components/DetailsModalFields';
import {
  cardHintStyle, errorTextColor, formCheckboxLabelStyle, formControlStyle, formFieldLabelStyle, themedCheckboxStyle,
} from '@/components/formChrome';
import { staffProfileLabel, toggleStaffProfile } from '@/app/[locale]/staff/staffProfile';
import {
  REMINDER_DESCRIPTION_MAX, REMINDER_DUE_MODES, REMINDER_SUMMARY_MAX, reminderBody, reminderFormError, reminderFormOf,
  reminderRecipientsText, reminderStaffOptions, type ReminderForm, type ReminderOptions, type StaffReminder,
} from '@/lib/staffReminders';

/** The due rule as a sentence, its date through the gym's own format. */
export function useReminderDueText(): (r: Pick<StaffReminder, 'due_mode' | 'due_date'>) => string {
  const t = useTranslations('reminders');
  const fmt: GymFormatSettings = useGymFormatSettings();
  return (r) => t(`due_${r.due_mode}`, { date: formatGymDateOnly(r.due_date, fmt) });
}

export function useReminderRecipientsText(): (r: StaffReminder) => string {
  const t = useTranslations('reminders');
  const ts = useTranslations('staff');
  return (r) => reminderRecipientsText(r, (k) => t(k), (p) => staffProfileLabel(p, (k) => ts(k as any)));
}

/** The red warning of a reminder whose date has been reached. */
export function ReminderDueWarning() {
  const t = useTranslations('reminders');
  return (
    <span role="img" aria-label={t('due_warning')} title={t('due_warning')} data-testid="reminder-due-warning"
      style={{ display: 'inline-flex', flexShrink: 0, color: errorTextColor }}>
      <CommunicationIcon id="warning" size={20} />
    </span>
  );
}

const optionsBoxStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: '6px 16px', maxHeight: 132, overflowY: 'auto', marginBottom: 10 };
const fieldsetStyle: React.CSSProperties = { border: 'none', padding: 0, margin: '0 0 14px', minWidth: 0 };

/** Create (`reminder` null) or edit a reminder. */
export function ReminderFormModal({ reminder, onClose, onSaved }: {
  reminder: StaffReminder | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('reminders');
  const ts = useTranslations('staff');
  const { apiFetch } = useApiClient();
  const [form, setForm] = useState<ReminderForm>(() => reminderFormOf(reminder));
  const [options, setOptions] = useState<ReminderOptions | null>(null);
  const [optionsError, setOptionsError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const patch = (next: Partial<ReminderForm>) => setForm((f) => ({ ...f, ...next }));

  useEffect(() => {
    apiFetch<ReminderOptions>('/staff-reminders/recipient-options').then(setOptions).catch(() => setOptionsError(true));
  }, [apiFetch]);

  async function save() {
    if (saving) return;
    const problem = reminderFormError(form);
    if (problem) { setError(t(problem)); return; }
    setSaving(true);
    setError(null);
    try {
      await apiFetch(reminder ? `/staff-reminders/${reminder.id}` : '/staff-reminders', {
        method: reminder ? 'PUT' : 'POST', body: JSON.stringify(reminderBody(form)),
      });
      onSaved();
    } catch {
      setError(t('error_save'));
      setSaving(false);
    }
  }

  const selfLabel = !reminder || reminder.is_mine ? t('recipient_self') : (reminder.created_by ?? t('recipient_creator'));
  const staff = options ? reminderStaffOptions(options, reminder) : [];

  return (
    <CrudModal
      open
      scrollBody
      title={reminder ? t('form_edit') : t('form_new')}
      error={error}
      saving={saving}
      cancelLabel={t('cancel')}
      saveLabel={saving ? t('saving') : t('accept')}
      onCancel={() => { if (!saving) onClose(); }}
      onSave={save}
    >
      <fieldset style={fieldsetStyle} data-testid="reminder-recipients">
        <legend style={formFieldLabelStyle}>{t('label_recipients')}</legend>
        <div style={optionsBoxStyle}>
          <label style={formCheckboxLabelStyle}>
            <input type="checkbox" style={themedCheckboxStyle} checked={form.self} onChange={(e) => patch({ self: e.target.checked })} />
            {selfLabel}
          </label>
          <label style={formCheckboxLabelStyle}>
            <input type="checkbox" style={themedCheckboxStyle} checked={form.all} onChange={(e) => patch({ all: e.target.checked })} />
            {t('recipient_all')}
          </label>
        </div>
        {optionsError && <p style={cardHintStyle}>{t('options_error')}</p>}
        {!form.all && options && (
          <>
            <div style={formFieldLabelStyle}>{t('group_profiles')}</div>
            <div style={optionsBoxStyle}>
              {options.profiles.map((p) => (
                <label key={p} style={formCheckboxLabelStyle}>
                  <input type="checkbox" style={themedCheckboxStyle} checked={form.profiles.includes(p)}
                    onChange={(e) => patch({ profiles: toggleStaffProfile(form.profiles, p, e.target.checked) })} />
                  {staffProfileLabel(p, (k) => ts(k as any))}
                </label>
              ))}
            </div>
            <div style={formFieldLabelStyle}>{t('group_staff')}</div>
            {staff.length === 0 ? <p style={cardHintStyle}>{t('no_staff')}</p> : (
              <div style={optionsBoxStyle}>
                {staff.map((s) => (
                  <label key={s.id} style={formCheckboxLabelStyle}>
                    <input type="checkbox" style={themedCheckboxStyle} checked={form.staff.includes(s.id)}
                      onChange={(e) => patch({ staff: e.target.checked ? [...form.staff, s.id] : form.staff.filter((id) => id !== s.id) })} />
                    {s.name}
                  </label>
                ))}
              </div>
            )}
          </>
        )}
      </fieldset>

      <fieldset style={fieldsetStyle} data-testid="reminder-due">
        <legend style={formFieldLabelStyle}>{t('label_due')}</legend>
        {REMINDER_DUE_MODES.map((mode) => (
          <label key={mode} style={{ ...formCheckboxLabelStyle, display: 'flex', marginBottom: 6 }}>
            <input type="radio" name="reminder-due-mode" style={themedCheckboxStyle} checked={form.due_mode === mode} onChange={() => patch({ due_mode: mode })} />
            {t(`due_mode_${mode}`)}
          </label>
        ))}
        <p style={cardHintStyle}>{t(`due_hint_${form.due_mode}`)}</p>
        {form.due_mode !== 'none' && (
          <input type="date" aria-label={t('label_date')} value={form.due_date} onChange={(e) => patch({ due_date: e.target.value })}
            style={{ ...formControlStyle, marginTop: 8 }} />
        )}
      </fieldset>

      <label style={formFieldLabelStyle} htmlFor="reminder-summary">{t('label_summary')}</label>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
        <CommunicationIconPicker value={form.icon} onChange={(icon) => patch({ icon })} disabled={saving} />
        <input id="reminder-summary" value={form.summary} maxLength={REMINDER_SUMMARY_MAX}
          onChange={(e) => patch({ summary: e.target.value })} style={formControlStyle} />
      </div>
      <label style={formFieldLabelStyle} htmlFor="reminder-description">{t('label_description')}</label>
      <textarea id="reminder-description" value={form.description} maxLength={REMINDER_DESCRIPTION_MAX} rows={5}
        onChange={(e) => patch({ description: e.target.value })} style={{ ...formControlStyle, resize: 'vertical' }} />
    </CrudModal>
  );
}

/** Everything a reminder holds, read-only. */
export function ReminderDetailsModal({ reminder, onClose }: { reminder: StaffReminder; onClose: () => void }) {
  const t = useTranslations('reminders');
  const fmt = useGymFormatSettings();
  const dueText = useReminderDueText();
  const recipientsText = useReminderRecipientsText();
  return (
    <CrudModal open hideSave scrollBody title={reminder.summary} cancelLabel={t('close')} saveLabel="" onCancel={onClose} onSave={onClose}
      headerAside={reminder.icon ? <CommunicationIcon id={reminder.icon} size={24} /> : undefined}>
      <div style={{ display: 'grid', gap: 12 }} data-testid="reminder-details">
        <DetailsModalField label={t('label_description')} value={reminder.description ?? '—'} />
        <DetailsModalField label={t('label_recipients')} value={recipientsText(reminder)} />
        <div style={detailsModalGridStyle}>
          <DetailsModalField label={t('label_due')} value={dueText(reminder)} hint={reminder.is_due ? t('due_warning') : null} />
          <DetailsModalField label={t('label_status')} value={t('status_pending')} />
          <DetailsModalField label={t('label_created_at')} value={formatGymDateTime(reminder.created_at, fmt)} />
          <DetailsModalField label={t('label_created_by')} value={reminder.created_by ?? '—'} />
          {reminder.modified_at && <DetailsModalField label={t('label_modified_at')} value={formatGymDateTime(reminder.modified_at, fmt)} />}
          {reminder.modified_at && <DetailsModalField label={t('label_modified_by')} value={reminder.modified_by ?? '—'} />}
        </div>
      </div>
    </CrudModal>
  );
}
