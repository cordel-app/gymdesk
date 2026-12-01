'use client';

// #647 stages 2–3 — the Member's weekly Personal Training slot grid.
//
// Monday through Sunday in parallel columns (§1), showing the *recurring*
// slots the Member could take over the next 2 months, not individual dates.
// Stage 3 makes the grid interactive: each slot is a checkbox (§2, multiple
// slots across different days and times), and the Book button reserves the
// window for everything ticked (§3). The nightly rolling window is stage 4.
//
// Everything shown here — which occurrences count, which Professional
// Services the Member holds, whether a date is bookable and why not, and what
// a Book run actually did — is decided by
// /members/:memberId/personal-training-slots. This file formats, it never
// recomputes (CLAUDE.md: no business logic in the frontend).
//
// A slot is kept in the grid even when some of its dates are taken, per the
// #647 thread's Q5 answer ("if a slot is already booked or it is a festivity,
// system will silently ignore it"): the count line says how many of the
// window's dates are actually free, so a partly-blocked Monday reads as
// "7 / 9" rather than disappearing.
//
// Ticking a box does not write anything on its own — one Book request carries
// the whole selection, so the Member's weekly pattern and their bookings are
// stored in the same action. Unticking a slot and pressing Save drops the
// pattern without touching bookings already made (§5).

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { useModuleAccess } from '@/lib/useModuleAccess';
import {
  cardMutedTextStyle,
  cardSubLabelStyle,
  inlineActionsRowStyle,
  innerCardStyle,
  secondaryBtnSmall,
} from '@/components/formChrome';
import { primaryBtnSmall } from '@/components/ui';
import { SectionEditButton } from '@/components/SectionEditButton';
import {
  bookPath, familyBookingMemberIds, familyResultErrorKey, otherFamilyMembers,
  type FamilyBookMemberResult, type FamilyMember,
} from './slotFamilyBooking';
import { overWeeklyAllowance } from './slotWeeklyAllowance';
import { MemberScheduleEntries } from './MemberScheduleEntries';
import { isPreBooked } from '@/lib/bookingEntitlement';

type SlotDateStatus = 'available' | 'no_occurrence' | 'not_scheduled' | 'full' | 'already_booked';

interface SlotDate {
  date: string;
  calendar_event_id: number | null;
  status: SlotDateStatus;
  /** #3648 stage 3: `pre_booked` on a date the Member holds before its credit arrived. */
  entitlement_state?: 'pre_booked';
}

interface SlotIdentity {
  weekday: number;
  start_time: string;
  end_time: string;
  activity_type_id: number;
  professional_service_id: number;
  center_id: number | null;
}

interface WeeklySlot extends SlotIdentity {
  professional_service_name: string;
  activity_type_name: string;
  center_name: string | null;
  dates: SlotDate[];
  occurrence_count: number;
  available_count: number;
  already_booked_count: number;
  /** #3648 stage 3: of the dates held, the Pre-booked ones. */
  prebooked_count: number;
  fully_available: boolean;
  selected: boolean;
}

interface WeeklySlotDay {
  weekday: number;
  slots: WeeklySlot[];
}

interface MemberProfessionalService {
  professional_service_id: number;
  name: string;
  sessions: number;
  /** #3090 stage 4: sessions per week the member's plans include; null = no weekly allowance. */
  included_per_week: number | null;
}

interface StoredSelection extends SlotIdentity {
  id: number;
  matched: boolean;
}

interface PersonalTrainingSlots {
  timezone: string;
  window: { from: string; to: string; months: number };
  professional_services: MemberProfessionalService[];
  selections: StoredSelection[];
  days: WeeklySlotDay[];
}

interface BookResult {
  date: string;
  outcome: 'booked' | 'skipped' | 'failed';
  reason?: string;
}

interface BookReport {
  members?: FamilyBookMemberResult[];
  created: number;
  skipped: number;
  failed: number;
  // Absent on a family run, whose per-slot detail is under `members`.
  slots?: { weekday: number; start_time: string; end_time: string; results: BookResult[] }[];
}

/**
 * The API returns ISO weekdays (1=Mon … 7=Sun) so the grid reads Monday-first
 * as §1 asks; the shared `weekday` label namespace is keyed 0=Sun … 6=Sat, so
 * Sunday (7) folds back to 0.
 */
function weekdayKey(isoWeekday: number): string {
  return String(isoWeekday % 7);
}

/** DD/MM from a plain YYYY-MM-DD, without going through Date (no timezone shift). */
function fmtShortDay(date: string): string {
  const [, m, d] = date.split('-');
  return `${d}/${m}`;
}

/** The slot identity the API keys selections on, as a string for local state. */
function slotKey(s: SlotIdentity): string {
  return [
    s.weekday, s.start_time, s.end_time,
    s.activity_type_id, s.professional_service_id, s.center_id ?? '',
  ].join('|');
}

function identityOf(s: SlotIdentity): SlotIdentity {
  return {
    weekday: s.weekday,
    start_time: s.start_time,
    end_time: s.end_time,
    activity_type_id: s.activity_type_id,
    professional_service_id: s.professional_service_id,
    center_id: s.center_id,
  };
}

export function MemberPersonalTrainingSlots({ memberId }: { memberId: number }) {
  const t = useTranslations('members');
  const tWeekday = useTranslations('weekday');
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  // The API gates both writes on requireModuleWrite('MEMBERS'); a read-only
  // role still sees the grid, with the controls disabled and explained.
  const { canWrite, readOnlyTitle } = useModuleAccess('MEMBERS');
  const loadedRef = useRef(false);

  const [data, setData] = useState<PersonalTrainingSlots | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  // Ticked boxes, keyed by slot identity. Seeded from the stored selections.
  const [picked, setPicked] = useState<Record<string, SlotIdentity>>({});
  const [saving, setSaving] = useState(false);
  const [report, setReport] = useState<BookReport | null>(null);
  // #2604: the grid reads until Edit is pressed (#957 — an expanded card reads,
  // the Edit action writes). Cancel restores the stored selection.
  const [editing, setEditing] = useState(false);
  // #3090 stage 3: the member's family (read once) and who else Book also reserves for.
  const [family, setFamily] = useState<FamilyMember[]>([]);
  const [alsoFor, setAlsoFor] = useState<number[]>([]);

  function apply(payload: PersonalTrainingSlots) {
    setData(payload);
    const next: Record<string, SlotIdentity> = {};
    // Only selections the grid still offers can be re-submitted; an unmatched
    // one (the Member lost the service, §5) is reported below instead.
    for (const s of payload.selections) {
      if (s.matched) next[slotKey(s)] = identityOf(s);
    }
    setPicked(next);
  }

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    (async () => {
      try {
        apply(await apiFetch<PersonalTrainingSlots>(`/members/${memberId}/personal-training-slots`));
      } catch {
        setError(true);
      } finally {
        setLoading(false);
      }
      try {
        const res = await apiFetch<{ members: FamilyMember[] }>(`/members/${memberId}/product-purchases/assignees`);
        setFamily(res.members ?? []);
      } catch {
        setFamily([]);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function cancelEdit() {
    if (data) apply(data);
    setReport(null);
    setAlsoFor([]);
    setEditing(false);
  }

  function toggle(slot: WeeklySlot) {
    const key = slotKey(slot);
    setPicked((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = identityOf(slot);
      return next;
    });
  }

  async function submit(mode: 'save' | 'book') {
    if (saving) return;
    setSaving(true);
    setReport(null);
    const slots = Object.values(picked);
    try {
      if (mode === 'save') {
        await apiFetch(`/members/${memberId}/personal-training-slots/selections`, {
          method: 'PUT',
          body: JSON.stringify({ slots }),
        });
        toast(t('pt_slots_saved'), 'success');
      } else {
        const memberIds = familyBookingMemberIds(memberId, alsoFor, family);
        const result = await apiFetch<BookReport>(bookPath(memberId, memberIds), {
          method: 'POST',
          body: JSON.stringify(memberIds.length > 1 ? { member_ids: memberIds, slots } : { slots }),
        });
        setReport(result);
        toast(
          t('pt_slots_book_summary', {
            created: result.created, skipped: result.skipped, failed: result.failed,
          }),
          result.failed > 0 ? 'error' : 'success',
        );
      }
      // Re-read: booking changes every affected date's status, and the stored
      // pattern is now whatever the server accepted.
      apply(await apiFetch<PersonalTrainingSlots>(`/members/${memberId}/personal-training-slots`));
      if (mode === 'save') setEditing(false);
    } catch (err) {
      toast((err as Error).message || t('pt_slots_error'));
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <p style={dim}>{t('pt_slots_loading')}</p>;
  if (error) return <p style={dim}>{t('pt_slots_error')}</p>;
  if (!data) return null;

  if (data.professional_services.length === 0) {
    return <p style={dim}>{t('pt_slots_no_services')}</p>;
  }

  const hasAnySlot = data.days.some((d) => d.slots.length > 0);
  const unmatched = data.selections.filter((s) => !s.matched);
  const pickedCount = Object.keys(picked).length;
  // #3090 stage 4: a warning only. Saving and booking stay allowed.
  const overAllowance = overWeeklyAllowance(Object.values(picked), data.professional_services);

  return (
    <div>
      <p style={dim}>
        {t('pt_slots_window', { from: fmtShortDay(data.window.from), to: fmtShortDay(data.window.to) })}
        {' · '}
        {data.professional_services.map((s) => `${s.name} (${s.sessions})`).join(', ')}
      </p>


      {unmatched.length > 0 && (
        <p style={warn}>
          {t('pt_slots_unmatched', {
            count: unmatched.length,
            slots: unmatched
              .map((s) => `${tWeekday(weekdayKey(s.weekday))} ${s.start_time}`)
              .join(', '),
          })}
        </p>
      )}

      {/* #3090 stage 5: the schedule as entries the admin adds, edits and deletes. */}
      <MemberScheduleEntries
        memberId={memberId}
        days={data.days}
        services={data.professional_services}
        windowMonths={data.window.months}
        family={family}
        editing={editing}
        canWrite={canWrite}
        /* #3090 stage 6: the one entry into Edit mode sits beside the entries'
           title and is offered whenever the role may write, slots or not, so
           the schedule can always be managed from here. */
        headerAction={canWrite && !editing
          ? <SectionEditButton label={t('pt_slots_edit')} onClick={() => setEditing(true)} />
          : null}
        onChanged={async () => {
          apply(await apiFetch<PersonalTrainingSlots>(`/members/${memberId}/personal-training-slots`));
        }}
      />

      {overAllowance.map((o) => (
        <p key={o.professional_service_id} style={warn} role="status" data-testid="pt-slots-over-allowance">
          {t('pt_slots_over_allowance', { service: o.name, scheduled: o.scheduled, included: o.included })}
        </p>
      ))}

      {!hasAnySlot ? (
        <>
          <p style={dim}>{t('pt_slots_none', { months: data.window.months })}</p>
          {/* #3090 stage 6: with no slot to pick there is nothing to save, but
              Edit mode must still be leavable. */}
          {editing && (
            <div style={actions}>
              <button type="button" onClick={cancelEdit} style={secondaryButton}>
                {t('pt_slots_cancel')}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div style={grid}>
            {data.days.map((day) => (
              <div key={day.weekday} style={column}>
                <div style={columnHeader}>{tWeekday(weekdayKey(day.weekday))}</div>
                {day.slots.length === 0 ? (
                  <div style={emptyCell}>—</div>
                ) : (
                  day.slots.map((slot) => {
                    const key = slotKey(slot);
                    const isOpen = expanded === key;
                    const isPicked = Boolean(picked[key]);
                    return (
                      <div key={key} style={slot.available_count > 0 ? slotCard : slotCardBlocked}>
                        {editing ? (
                          <label style={pickRow} title={readOnlyTitle}>
                            <input
                              type="checkbox"
                              checked={isPicked}
                              disabled={!canWrite || saving}
                              onChange={() => toggle(slot)}
                            />
                            <span style={slotTime}>{slot.start_time}–{slot.end_time}</span>
                          </label>
                        ) : (
                          <div style={pickRow}>
                            <span style={slotTime}>
                              {isPicked ? '✓ ' : ''}{slot.start_time}–{slot.end_time}
                            </span>
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => setExpanded(isOpen ? null : key)}
                          style={slotButton}
                          aria-expanded={isOpen}
                        >
                          <div style={slotMeta}>{slot.professional_service_name}</div>
                          <div style={slotMeta}>{slot.activity_type_name}</div>
                          {slot.center_name && <div style={slotMeta}>{slot.center_name}</div>}
                          <div style={slot.fully_available ? countFull : countPartial}>
                            {t('pt_slots_available_count', {
                              available: slot.available_count,
                              total: slot.occurrence_count,
                            })}
                            {slot.already_booked_count > 0 && (
                              <span> · {t('pt_slots_already_booked_count', { count: slot.already_booked_count })}</span>
                            )}
                            {(slot.prebooked_count ?? 0) > 0 && (
                              <span> · {t('pt_slots_prebooked_count', { count: slot.prebooked_count })}</span>
                            )}
                          </div>
                        </button>
                        {isOpen && (
                          <ul style={dateList}>
                            {slot.dates.map((d) => (
                              <li key={d.date} style={dateRow}>
                                <span>{fmtShortDay(d.date)}</span>
                                <span style={d.status === 'available' ? dateOk : dateBlocked}>
                                  {isPreBooked(d) ? t('pt_slots_status_pre_booked') : t(`pt_slots_status_${d.status}`)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            ))}
          </div>

          {editing && canWrite && otherFamilyMembers(memberId, family).length > 0 && (
            <fieldset style={familyBox}>
              <legend style={dim}>{t('pt_slots_family_also')}</legend>
              {otherFamilyMembers(memberId, family).map((m) => (
                <label key={m.member_id} style={familyRow}>
                  <input
                    type="checkbox"
                    checked={alsoFor.includes(m.member_id)}
                    disabled={saving}
                    onChange={() => setAlsoFor((prev) => (
                      prev.includes(m.member_id) ? prev.filter((id) => id !== m.member_id) : [...prev, m.member_id]
                    ))}
                  />
                  <span>{m.name}</span>
                </label>
              ))}
            </fieldset>
          )}

          {editing && <div style={actions}>
            <span style={dim}>{t('pt_slots_selected_count', { count: pickedCount })}</span>
            <button
              type="button"
              onClick={() => submit('save')}
              disabled={!canWrite || saving}
              title={readOnlyTitle}
              style={secondaryButton}
            >
              {t('pt_slots_save')}
            </button>
            <button
              type="button"
              onClick={() => submit('book')}
              disabled={!canWrite || saving || pickedCount === 0}
              title={readOnlyTitle}
              style={primaryButton}
            >
              {saving ? t('pt_slots_booking') : t('pt_slots_book')}
            </button>
            <button type="button" onClick={cancelEdit} disabled={saving} style={secondaryButton}>
              {t('pt_slots_cancel')}
            </button>
          </div>}
        </>
      )}

      {report && (
        <div style={reportBox}>
          <p style={reportHeading}>
            {t('pt_slots_book_summary', {
              created: report.created, skipped: report.skipped, failed: report.failed,
            })}
          </p>
          {(report.members ?? []).map((r) => {
            const key = familyResultErrorKey(r);
            if (!key) return null;
            const name = family.find((m) => m.member_id === r.member_id)?.name ?? String(r.member_id);
            return <p key={r.member_id} style={warn}>{t(key, { name })}</p>;
          })}
          {(report.slots ?? []).map((s) => {
            const notBooked = s.results.filter((r) => r.outcome !== 'booked');
            if (notBooked.length === 0) return null;
            return (
              <div key={`${s.weekday}-${s.start_time}`} style={reportSlot}>
                <div style={slotMeta}>
                  {tWeekday(weekdayKey(s.weekday))} {s.start_time}–{s.end_time}
                </div>
                <ul style={dateList}>
                  {notBooked.map((r) => (
                    <li key={r.date} style={dateRow}>
                      <span>{fmtShortDay(r.date)}</span>
                      <span style={dateBlocked}>
                        {r.outcome === 'failed'
                          ? t('pt_slots_result_failed', { reason: r.reason ?? '' })
                          : t(`pt_slots_status_${(r.reason ?? 'no_occurrence') as SlotDateStatus}`)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// #929: the card, the muted text, the column headings and the Book/Cancel pair
// are `components/formChrome.ts`'s — what stays here is the weekly grid itself.
const dim: React.CSSProperties = { ...cardMutedTextStyle, margin: '0 0 8px' };
const warn: React.CSSProperties = { color: '#a06000', fontSize: 12, margin: '0 0 8px' };
const grid: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: 'repeat(7, minmax(120px, 1fr))',
  gap: 8, overflowX: 'auto',
};
const column: React.CSSProperties = { minWidth: 120 };
const columnHeader: React.CSSProperties = { ...cardSubLabelStyle, marginBottom: 6, textAlign: 'center' };
const emptyCell: React.CSSProperties = { color: '#ccc', fontSize: 12, textAlign: 'center', padding: '8px 0' };
const slotCard: React.CSSProperties = { ...innerCardStyle, padding: 0, marginBottom: 6 };
const slotCardBlocked: React.CSSProperties = { ...slotCard, background: '#fafafa', borderStyle: 'dashed' };
const pickRow: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px 0', cursor: 'pointer',
};
const slotButton: React.CSSProperties = {
  display: 'block', width: '100%', textAlign: 'left', background: 'none',
  border: 'none', padding: '2px 8px 6px', cursor: 'pointer', font: 'inherit',
};
const slotTime: React.CSSProperties = { fontSize: 13, fontWeight: 600 };
const slotMeta: React.CSSProperties = { fontSize: 12, color: '#888' };
const countFull: React.CSSProperties = { fontSize: 11, color: '#2e7d32', marginTop: 2 };
const countPartial: React.CSSProperties = { fontSize: 11, color: '#a06000', marginTop: 2 };
const dateList: React.CSSProperties = {
  listStyle: 'none', margin: 0, padding: '0 8px 8px', borderTop: '1px solid var(--gd-card-border, #e8e8ed)',
};
const dateRow: React.CSSProperties = {
  display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11, padding: '2px 0',
};
const dateOk: React.CSSProperties = { color: '#2e7d32' };
const dateBlocked: React.CSSProperties = { color: '#888' };
const actions: React.CSSProperties = { ...inlineActionsRowStyle, alignItems: 'center' };
// Book is this section's primary action, so it takes the Theme's primary-button
// colours (#912) rather than a green of its own.
const primaryButton = primaryBtnSmall();
const secondaryButton = secondaryBtnSmall;
const familyBox: React.CSSProperties = { border: 'none', padding: 0, margin: '8px 0' };
const familyRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, padding: '2px 0' };
const reportBox: React.CSSProperties = {
  marginTop: 10, padding: '8px 10px', background: '#fafafa',
  border: '1px solid #eee', borderRadius: 6,
};
const reportHeading: React.CSSProperties = { fontSize: 12, fontWeight: 600, margin: '0 0 6px' };
const reportSlot: React.CSSProperties = { marginBottom: 6 };
