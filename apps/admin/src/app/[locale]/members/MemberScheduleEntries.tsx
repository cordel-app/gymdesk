'use client';

// #3090 stage 5 — the Professional Services Schedule as a list of entries the
// admin creates, edits and deletes. An entry is one weekly slot and the family
// members it is for. Everything is decided by
// /members/:memberId/personal-training-slots/entries; this file formats and
// builds requests (`scheduleEntriesView.ts`). Like the grid below it, the list
// reads until the section's Edit is pressed (#957): the `+ Add`, `Edit` and `✕`
// controls exist only in Edit mode. Since stage 6 that Edit button sits beside
// this list's title and is offered whether or not any slot exists. Since stage 7
// `+ Add schedule entry` always opens the flow: staff choose the Professional
// Service first, the slots are narrowed to that service afterwards, and when none
// is offered the flow says which Activity schedule is missing and stays open.
// Entries are listed under their parent Professional Service. Since stage 8
// each service is one `ProfessionalServiceRow` (the Balance section's layout):
// image, name, a one-line summary of its schedule and an Active / None chip,
// expanding to the entries. Since stage 9 there is no section-level Edit: an
// expanded service lists its schedule rules each with Edit and ✕, and a
// `+ Add Schedule Rule` beneath them that — only when pressed — re-reads the
// two-month projection and shows that service's slots as a weekly table
// (weekday columns, a checkbox per slot, its availability percentage in a chip);
// Save asks for confirmation and posts every ticked slot in one request, which
// books the earliest classes the balance covers and Pre-books the rest where the
// booking path allows it (#3648). Since stage 11 the rule starts with every
// family member of the first plan regularly providing the service ticked (the
// API's `default_member_ids`), the table is a real table — weekdays in its
// header, the slots above 50 % below them — and when no slot qualifies the
// reason is said in red and Save says it again rather than doing nothing.

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import {
  cardMutedTextStyle,
  cardSubLabelStyle,
  dashedAddBtnStyle,
  formControlStyle,
  formErrorStyle,
  formFieldLabelStyle,
  inlineActionsRowStyle,
  innerCardStyle,
  rowRemoveBtnStyle,
  secondaryBtnSmall,
} from '@/components/formChrome';
import { primaryBtnSmall } from '@/components/ui';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { cardSectionHeaderStyle } from '@/components/CardSectionHeader';
import type { FamilyMember } from './slotFamilyBooking';
import {
  availabilityBadgeStatus, availabilityTone, createEntriesBody, deleteEntryBody, entryErrorKey,
  entryServiceOptions, entrySlotKey, entrySlotOptionsForService, scheduleRuleConfirmation,
  scheduleServiceRows, scheduleSummarySlots, slotAvailabilityPercent, toggleEntryMember, toggleRuleSlot,
  RULE_SLOT_MIN_AVAILABILITY_PERCENT, initialRuleMembers, ruleAvailabilityColumns, updateEntryBody, weeklyTableRows,
  type AvailabilitySlot, type OfferedSlot, type ScheduleEntry, type ScheduleServiceSource,
} from './scheduleEntriesView';
import { ProfessionalServiceRow } from './ProfessionalServiceRow';
import { StatusBadge } from '@/components/StatusBadge';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';

interface Draft {
  /** The entry being edited (stage 9: a new rule is added through the weekly table). */
  entry: ScheduleEntry;
  /** #3090 stage 7: chosen before any slot is offered; null until staff pick one. */
  serviceId: number | null;
  slotKey: string;
  memberIds: number[];
}

/** #3090 stage 9: the `+ Add Schedule Rule` flow of one service. */
interface RuleDraft {
  serviceId: number;
  /** True while the projection is being re-read. */
  loading: boolean;
  /** Ticked slot keys. */
  slotKeys: string[];
  memberIds: number[];
  confirming: boolean;
}

export function MemberScheduleEntries({
  memberId, days, services, windowMonths, family, canWrite, onChanged,
}: {
  memberId: number;
  /** #3090 stage 7: the Professional Services the member holds, as the API reports them. */
  services: { professional_service_id: number; name: string; default_member_ids?: number[] }[];
  /** #3648 stage 3: the rolling window, as the API reports it (`window.months`), for the copy. */
  windowMonths: number;
  days: { weekday: number; slots: AvailabilitySlot[] }[];
  family: FamilyMember[];
  canWrite: boolean;
  /** Re-reads the grid (after a write, and when a rule is about to be added). */
  onChanged: () => Promise<void> | void;
}) {
  const t = useTranslations('members');
  const tWeekday = useTranslations('weekday');
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const [entries, setEntries] = useState<ScheduleEntry[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [rule, setRule] = useState<RuleDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ScheduleEntry | null>(null);
  // #3090 stage 8: the services as the Balance section lists them (image, order),
  // which rows are open, and whose image is shown full size.
  const [walletServices, setWalletServices] = useState<ScheduleServiceSource[]>([]);
  const [openIds, setOpenIds] = useState<number[]>([]);
  const [imageRow, setImageRow] = useState<ScheduleServiceSource | null>(null);

  const path = `/members/${memberId}/personal-training-slots/entries`;

  useEffect(() => {
    apiFetch<{ entries: ScheduleEntry[] }>(path)
      .then((r) => setEntries(r.entries))
      .catch(() => setEntries([]));
    apiFetch<ScheduleServiceSource[]>(`/members/${memberId}/professional-services/wallet`)
      .then((r) => setWalletServices(Array.isArray(r) ? r : []))
      .catch(() => setWalletServices([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId]);

  // The family as the selector lists it: the card's member always among them.
  const people: FamilyMember[] = family.some((m) => m.member_id === memberId)
    ? family
    : [{ member_id: memberId, name: t('pt_entries_this_member'), is_owner: false }, ...family];

  function label(s: OfferedSlot): string {
    return [
      `${tWeekday(String(s.weekday % 7))} ${s.start_time}–${s.end_time}`,
      s.professional_service_name,
      s.activity_type_name,
      s.center_name,
    ].filter(Boolean).join(' · ');
  }

  // #3090 stage 9: availability is searched only now — the projection is
  // re-read before the weekly table is shown.
  async function startAddRule(serviceId: number) {
    setError(null);
    setDraft(null);
    setRule({
      serviceId, loading: true, slotKeys: [],
      memberIds: initialRuleMembers(services, serviceId, people, memberId), confirming: false,
    });
    try {
      await onChanged();
    } finally {
      setRule((r) => (r && r.serviceId === serviceId ? { ...r, loading: false } : r));
    }
  }

  function ruleSlots(r: RuleDraft): AvailabilitySlot[] {
    const all = ruleAvailabilityColumns(days, r.serviceId).columns.flatMap((c) => c.slots);
    return all.filter((s) => r.slotKeys.includes(entrySlotKey(s)));
  }

  /** #3090 stage 11: why the rule table is not shown, or null when it has a slot. */
  function noSlotReason(r: RuleDraft, serviceName: string): string | null {
    const { columns, offered } = ruleAvailabilityColumns(days, r.serviceId);
    if (columns.some((c) => c.slots.length > 0)) return null;
    return offered
      ? t('pt_rule_no_slots_above_threshold', { service: serviceName, percent: RULE_SLOT_MIN_AVAILABILITY_PERCENT, months: windowMonths })
      : t('pt_entries_no_slots', { service: serviceName, months: windowMonths });
  }

  function askToSaveRule(serviceName: string) {
    if (!rule || saving) return;
    const reason = noSlotReason(rule, serviceName);
    if (reason) { setError(reason); return; }
    if (rule.slotKeys.length === 0) { setError(t('pt_rule_error_pick_slot')); return; }
    if (rule.memberIds.length === 0) { setError(t('pt_entries_error_pick_member')); return; }
    setError(null);
    setRule({ ...rule, confirming: true });
  }

  async function saveRule() {
    if (!rule || saving) return;
    const slots = ruleSlots(rule);
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch<{ entries: ScheduleEntry[]; created: number; prebooked?: number }>(path, {
        method: 'POST',
        body: JSON.stringify(createEntriesBody(slots, rule.memberIds)),
      });
      setEntries(res.entries);
      setRule(null);
      toast(t('pt_rule_saved', { created: res.created, prebooked: res.prebooked ?? 0 }), 'success');
      await onChanged();
    } catch (err) {
      setRule((r) => (r ? { ...r, confirming: false } : r));
      setError(refusal(err));
    } finally {
      setSaving(false);
    }
  }

  function startEdit(entry: ScheduleEntry) {
    setError(null);
    setRule(null);
    setDraft({
      entry, serviceId: entry.professional_service_id, slotKey: entrySlotKey(entry),
      memberIds: entry.members.map((m) => m.member_id),
    });
  }

  function chooseService(value: string) {
    if (!draft) return;
    const serviceId = value === '' ? null : Number(value);
    const own = draft.entry.professional_service_id === serviceId ? entrySlotKey(draft.entry) : null;
    const first = entrySlotOptionsForService(days, serviceId)[0];
    setError(null);
    setDraft({ ...draft, serviceId, slotKey: own ?? (first ? entrySlotKey(first) : '') });
  }

  function refusal(err: unknown): string {
    const e = err as { message?: string; body?: { code?: string } };
    const key = entryErrorKey(e.body?.code);
    return key ? t(key) : (e.message || t('pt_entries_error'));
  }

  async function save() {
    if (!draft || saving) return;
    if (draft.serviceId === null) { setError(t('pt_entries_error_pick_service')); return; }
    const options = entrySlotOptionsForService(days, draft.serviceId, draft.entry);
    const slot = options.find((o) => entrySlotKey(o) === draft.slotKey);
    if (!slot) { setError(t('pt_entries_error_pick_slot')); return; }
    if (draft.memberIds.length === 0) { setError(t('pt_entries_error_pick_member')); return; }
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch<{ entries: ScheduleEntry[]; created: number }>(path, {
        method: 'PUT',
        body: JSON.stringify(updateEntryBody(draft.entry, slot, draft.memberIds)),
      });
      setEntries(res.entries);
      setDraft(null);
      toast(t('pt_entries_saved', { created: res.created }), 'success');
      await onChanged();
    } catch (err) {
      setError(refusal(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove(entry: ScheduleEntry) {
    if (saving) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ entries: ScheduleEntry[] }>(path, {
        method: 'DELETE',
        body: JSON.stringify(deleteEntryBody(entry)),
      });
      setEntries(res.entries);
      toast(t('pt_entries_deleted'), 'success');
      await onChanged();
    } catch (err) {
      toast(refusal(err));
    } finally {
      setSaving(false);
      setDeleting(null);
    }
  }

  if (entries === null) return null;

  const form = (current: ScheduleEntry) => {
    if (!draft) return null;
    const serviceOptions = entryServiceOptions(services, days, current);
    const slotOptions = entrySlotOptionsForService(days, draft.serviceId, current);
    const serviceName = serviceOptions.find((o) => o.professional_service_id === draft.serviceId)?.name ?? '';
    return (
    <div style={formBox}>
      <label style={formFieldLabelStyle}>
        {t('pt_entries_service')}
        <select
          style={formControlStyle}
          value={draft.serviceId ?? ''}
          disabled={saving}
          onChange={(e) => chooseService(e.target.value)}
        >
          <option value="">{t('pt_entries_service_placeholder')}</option>
          {serviceOptions.map((o) => (
            <option key={o.professional_service_id} value={o.professional_service_id}>{o.name}</option>
          ))}
        </select>
      </label>
      {serviceOptions.length === 0 && <p style={dim}>{t('pt_entries_no_services')}</p>}
      {draft.serviceId !== null && slotOptions.length === 0 && (
        <p style={dim} role="status">
          {t('pt_entries_no_slots', { service: serviceName, months: windowMonths })}
        </p>
      )}
      {slotOptions.length > 0 && (
        <label style={formFieldLabelStyle}>
          {t('pt_entries_slot')}
          <select
            style={formControlStyle}
            value={draft.slotKey}
            disabled={saving}
            onChange={(e) => setDraft({ ...draft, slotKey: e.target.value })}
          >
            {slotOptions.map((o) => (
              <option key={entrySlotKey(o)} value={entrySlotKey(o)}>{label(o)}</option>
            ))}
          </select>
        </label>
      )}
      {membersFieldset(draft.memberIds, (id) => setDraft({ ...draft, memberIds: toggleEntryMember(draft.memberIds, id) }))}
      <p style={dim}>{t('pt_entries_bookings_kept', { months: windowMonths })}</p>
      {error && <p style={formErrorStyle}>{error}</p>}
      <div style={inlineActionsRowStyle}>
        <button type="button" style={primaryBtnSmall()} onClick={save} disabled={saving || slotOptions.length === 0}>
          {saving ? t('pt_slots_booking') : t('pt_entries_save')}
        </button>
        <button type="button" style={secondaryBtnSmall} onClick={() => setDraft(null)} disabled={saving}>
          {t('pt_slots_cancel')}
        </button>
      </div>
    </div>
    );
  };

  const membersFieldset = (selected: number[], onToggle: (id: number) => void) => (
    <fieldset style={fieldset}>
      <legend style={formFieldLabelStyle}>{t('pt_entries_members')}</legend>
      {people.map((m) => (
        <label key={m.member_id} style={memberRow}>
          <input
            type="checkbox"
            checked={selected.includes(m.member_id)}
            disabled={saving}
            onChange={() => onToggle(m.member_id)}
          />
          <span>{m.name}</span>
        </label>
      ))}
    </fieldset>
  );

  // #3090 stage 9: the weekly availability table of one service. Stage 11: a real
  // table (weekdays in the header row), and the no-slot reason in red.
  const ruleForm = (r: RuleDraft, serviceName: string) => {
    if (r.loading) return <p style={dim} role="status">{t('pt_rule_searching')}</p>;
    const { columns, offered } = ruleAvailabilityColumns(days, r.serviceId);
    const reason = noSlotReason(r, serviceName);
    // One red line: the error a Save raised, else why there is no table.
    const message = error ?? reason;
    return (
      <div style={formBox}>
        <div style={cardSubLabelStyle}>{t('pt_rule_title', { service: serviceName, months: windowMonths })}</div>
        {/* #3090 stage 10: the visibility threshold and the percentages share one window. */}
        {offered && <p style={dim}>{t('pt_rule_threshold_note', { percent: RULE_SLOT_MIN_AVAILABILITY_PERCENT, months: windowMonths })}</p>}
        {reason === null && (
          <div style={tableWrap}>
            <table style={weekTable} aria-label={t('pt_rule_table_aria', { service: serviceName })}>
              <thead>
                <tr>
                  {columns.map((col) => (
                    <th key={col.weekday} scope="col" style={weekHeader}>{tWeekday(String(col.weekday % 7))}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {weeklyTableRows(columns).map((cells, i) => (
                  <tr key={i}>
                    {cells.map((slot, j) => {
                      if (!slot) return <td key={j} style={weekCell} />;
                      const key = entrySlotKey(slot);
                      const percent = slotAvailabilityPercent(slot);
                      return (
                        <td key={key} style={weekCell}>
                          <label style={weekSlot} title={[slot.activity_type_name, slot.center_name].filter(Boolean).join(' · ')}>
                            <span style={weekSlotLine}>
                              <input
                                type="checkbox"
                                checked={r.slotKeys.includes(key)}
                                disabled={saving}
                                onChange={() => setRule({ ...r, slotKeys: toggleRuleSlot(r.slotKeys, slot) })}
                              />
                              <span style={weekTime}>{slot.start_time}–{slot.end_time}</span>
                            </span>
                            <span style={weekChip}>
                              <StatusBadge
                                status={availabilityBadgeStatus(availabilityTone(percent))}
                                label={t('pt_rule_percent', { percent })}
                              />
                            </span>
                          </label>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {membersFieldset(r.memberIds, (id) => setRule({ ...r, memberIds: toggleEntryMember(r.memberIds, id) }))}
        <p style={dim}>{t('pt_rule_hint', { months: windowMonths })}</p>
        {message && <p style={formErrorStyle} role="alert">{message}</p>}
        <div style={inlineActionsRowStyle}>
          <button type="button" style={primaryBtnSmall()} onClick={() => askToSaveRule(serviceName)} disabled={saving}>
            {saving ? t('pt_slots_booking') : t('pt_rule_save')}
          </button>
          <button type="button" style={secondaryBtnSmall} onClick={() => { setRule(null); setError(null); }} disabled={saving}>
            {t('pt_slots_cancel')}
          </button>
        </div>
      </div>
    );
  };

  const confirmation = rule?.confirming ? scheduleRuleConfirmation(ruleSlots(rule)) : null;

  return (
    <div style={section}>
      <div style={cardSectionHeaderStyle}>
        <div style={{ ...cardSubLabelStyle, margin: 0 }}>{t('pt_entries_title')}</div>
      </div>
      {entries.length === 0 && walletServices.length === 0 && <p style={dim}>{t('pt_entries_none')}</p>}
      {/* #3090 stage 8: one row per Professional Service, in the Balance
          section's layout, with its schedule summarised beside it and an
          Active / None chip; expanding it lists the entries. */}
      {scheduleServiceRows(walletServices, entries).map((svc) => {
        const id = svc.professional_service_id;
        const isOpen = openIds.includes(id) || draft?.entry.professional_service_id === id || rule?.serviceId === id;
        const { slots, more } = scheduleSummarySlots(svc.entries);
        const summary = svc.entries.length === 0
          ? t('pt_schedule_summary_none')
          : [
            ...slots.map((sl) => `${tWeekday(String(sl.weekday % 7))} ${sl.start_time}–${sl.end_time}`),
            ...(more > 0 ? [t('pt_schedule_summary_more', { count: more })] : []),
          ].join(', ');
        return (
          <ProfessionalServiceRow
            key={id}
            name={svc.name}
            imageThumbnailUrl={svc.image_thumbnail_url}
            onImageClick={() => setImageRow(walletServices.find((w) => w.professional_service_id === id) ?? svc)}
            summary={summary}
            chip={(
              <StatusBadge
                status={svc.status === 'active' ? 'active' : 'inactive'}
                label={t(svc.status === 'active' ? 'pt_schedule_status_active' : 'pt_schedule_status_none')}
              />
            )}
            expanded={isOpen}
            onToggle={() => setOpenIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))}
            toggleLabel={t('pt_schedule_toggle', { service: svc.name })}
          >
            {svc.entries.length === 0 && rule?.serviceId !== id
              ? <p style={dim}>{t('pt_schedule_service_none')}</p>
              : svc.entries.map((entry) => {
                const key = entrySlotKey(entry);
                const isEditing = draft !== null && entrySlotKey(draft.entry) === key;
                return (
                  <div key={key} style={row}>
                    {isEditing ? form(entry) : (
                      <div style={rowLine}>
                        <div>
                          <div style={rowTitle}>{label(entry)}</div>
                          <div style={dim}>{entry.members.map((m) => m.name).join(', ')}</div>
                        </div>
                        {canWrite && (
                          <div style={rowActions}>
                            <button type="button" style={secondaryBtnSmall} disabled={saving || !!draft || !!rule} onClick={() => startEdit(entry)}>
                              {t('pt_entries_edit')}
                            </button>
                            <button
                              type="button"
                              style={rowRemoveBtnStyle}
                              disabled={saving}
                              aria-label={t('pt_entries_delete_aria', { slot: label(entry) })}
                              onClick={() => setDeleting(entry)}
                            >
                              ✕
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            {rule?.serviceId === id && <div style={row}>{ruleForm(rule, svc.name)}</div>}
            {canWrite && rule?.serviceId !== id && (
              // #3090 stage 9: availability is searched only when this is pressed.
              <button
                type="button"
                style={{ ...dashedAddBtnStyle, marginTop: 6 }}
                onClick={() => void startAddRule(id)}
                disabled={saving || !!draft || !!rule}
              >
                {t('pt_rule_add')}
              </button>
            )}
          </ProfessionalServiceRow>
        );
      })}
      <ProfessionalServiceImageModal
        target={imageRow ? { name: imageRow.name, imageUrl: imageRow.image_url ?? imageRow.image_thumbnail_url, description: imageRow.display_description } : null}
        onClose={() => setImageRow(null)}
        closeLabel={t('prof_services_close')}
        noImageLabel={t('prof_services_no_image')}
        noDescriptionLabel={t('prof_services_no_description')}
      />
      <ConfirmDialog
        open={confirmation !== null}
        tone="primary"
        title={t('pt_rule_confirm_title')}
        message={t('pt_rule_confirm_message', { months: windowMonths })}
        details={confirmation ? (
          <div>
            <ul style={confirmList}>
              {confirmation.days.map((d) => (
                <li key={d.weekday}><strong>{tWeekday(String(d.weekday % 7))}</strong>: {d.times.join(', ')}</li>
              ))}
            </ul>
            <p style={{ margin: '8px 0 0', fontSize: 14 }}>{t('pt_rule_confirm_per_week', { count: confirmation.perWeek })}</p>
          </div>
        ) : null}
        confirmLabel={t('pt_rule_confirm')}
        cancelLabel={t('pt_slots_cancel')}
        busy={saving}
        onConfirm={() => void saveRule()}
        onCancel={() => setRule((r) => (r ? { ...r, confirming: false } : r))}
      />
      <ConfirmDialog
        open={deleting !== null}
        title={t('pt_entries_delete_title')}
        message={deleting ? label(deleting) : ''}
        question={t('pt_entries_delete_confirm')}
        confirmLabel={t('pt_entries_delete')}
        cancelLabel={t('pt_slots_cancel')}
        busy={saving}
        onConfirm={() => { if (deleting) void remove(deleting); }}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

const section: React.CSSProperties = { marginBottom: 12 };
const dim: React.CSSProperties = { ...cardMutedTextStyle, margin: '2px 0 0' };
const row: React.CSSProperties = { ...innerCardStyle, padding: '8px 10px', margin: '6px 0' };
const rowLine: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 };
const rowTitle: React.CSSProperties = { fontSize: 13, fontWeight: 600 };
const rowActions: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10 };
const formBox: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8 };
const fieldset: React.CSSProperties = { border: 'none', padding: 0, margin: 0 };
const memberRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, padding: '2px 0' };
// #3090 stage 11: the weekly availability table — weekdays in the header row,
// each weekday's slots running down its column.
const tableWrap: React.CSSProperties = { overflowX: 'auto' };
const weekTable: React.CSSProperties = {
  borderCollapse: 'separate', borderSpacing: 6, width: '100%', tableLayout: 'fixed', minWidth: 7 * 104,
};
const weekHeader: React.CSSProperties = { ...cardSubLabelStyle, margin: 0, textAlign: 'center' };
const weekCell: React.CSSProperties = { verticalAlign: 'top', padding: 0 };
const weekSlot: React.CSSProperties = {
  ...innerCardStyle, padding: '6px 8px', margin: 0, display: 'flex', flexDirection: 'column', gap: 4, cursor: 'pointer',
};
const weekSlotLine: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6 };
const weekTime: React.CSSProperties = { fontSize: 13, fontWeight: 600 };
const weekChip: React.CSSProperties = { fontSize: 12 };
const confirmList: React.CSSProperties = { margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.6 };
