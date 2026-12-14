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
// #3090 stage 9: the grid only reads. The section-level Edit (and with it the
// grid's tick boxes, Save, Book and the family selector) is gone: schedule
// rules are added, edited and removed per Professional Service in
// `MemberScheduleEntries`, whose `+ Add Schedule Rule` shows that service's
// weekly availability table.

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { CalendarIcon } from '@/components/icons/NavIcons';
import { calendarEventOnDateHref } from '@/lib/homeDashboard';
import { useApiClient } from '@/lib/apiClient';
import { useModuleAccess } from '@/lib/useModuleAccess';
import {
  cardMutedTextStyle,
  cardSubLabelStyle,
  innerCardStyle,
} from '@/components/formChrome';
import { type FamilyMember } from './slotFamilyBooking';
import { overWeeklyAllowance } from './slotWeeklyAllowance';
import { MemberScheduleEntries } from './MemberScheduleEntries';
import { isPreBooked } from '@/lib/bookingEntitlement';

type SlotDateStatus = 'available' | 'no_occurrence' | 'not_scheduled' | 'full' | 'already_booked' | 'member_cancelled';

interface SlotDate {
  date: string;
  calendar_event_id: number | null;
  status: SlotDateStatus;
  /** #3648 stage 3: `pre_booked` on a date the Member holds before its credit arrived. */
  entitlement_state?: 'pre_booked';
  /** #4209: the family members holding a place on this date (schedule only). */
  booked_members?: { member_id: number; name: string }[];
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
  /** #3090 stage 9: available over expected dates, rounded down (100 = every date free). */
  availability_percent?: number;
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
  /** What the member could take: the availability `+ Add Schedule Rule` offers. */
  days: WeeklySlotDay[];
  /** #4093: the slots a family member holds — the only ones the grid draws. */
  schedule_days?: WeeklySlotDay[];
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

export function MemberPersonalTrainingSlots({ memberId }: { memberId: number }) {
  const t = useTranslations('members');
  const tWeekday = useTranslations('weekday');
  const locale = useLocale();
  const { apiFetch } = useApiClient();
  // The API gates the schedule writes on requireModuleWrite('MEMBERS'); a
  // read-only role still sees the grid and the rules, with no write control.
  const { canWrite } = useModuleAccess('MEMBERS');
  const loadedRef = useRef(false);

  const [data, setData] = useState<PersonalTrainingSlots | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  // #3090 stage 9: the member's family, read once, for the rule's members.
  const [family, setFamily] = useState<FamilyMember[]>([]);

  function apply(payload: PersonalTrainingSlots) {
    setData(payload);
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

  if (loading) return <p style={dim}>{t('pt_slots_loading')}</p>;
  if (error) return <p style={dim}>{t('pt_slots_error')}</p>;
  if (!data) return null;

  if (data.professional_services.length === 0) {
    return <p style={dim}>{t('pt_slots_no_services')}</p>;
  }

  // #4093: the grid is the family's schedule, never the service's availability.
  const scheduleDays = data.schedule_days ?? [];
  const hasAnySlot = scheduleDays.some((d) => d.slots.length > 0);
  const unmatched = data.selections.filter((s) => !s.matched);
  // #3090 stage 4: a warning only, over the member's stored weekly pattern.
  const overAllowance = overWeeklyAllowance(data.selections.filter((s) => s.matched), data.professional_services);

  return (
    <div>
      {/* #4209: the family's booking summary comes first, right under the heading. */}
      {!hasAnySlot ? (
        <p style={dim} data-testid="pt-slots-no-family-schedule">{t('pt_slots_no_family_schedule')}</p>
      ) : (
        <>
          <div style={grid}>
            {scheduleDays.map((day) => (
              <div key={day.weekday} style={column}>
                <div style={columnHeader}>{tWeekday(weekdayKey(day.weekday))}</div>
                {day.slots.length === 0 ? (
                  <div style={emptyCell}>—</div>
                ) : (
                  day.slots.map((slot) => {
                    const key = slotKey(slot);
                    const isOpen = expanded === key;
                    const isPicked = slot.selected;
                    return (
                      <div key={key} style={slot.available_count > 0 ? slotCard : slotCardBlocked}>
                        <div style={pickRow}>
                          <span style={slotTime}>
                            {isPicked ? '✓ ' : ''}{slot.start_time}–{slot.end_time}
                          </span>
                        </div>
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
                              <li key={d.date} style={dateRow} data-testid={`pt-slots-date-${d.date}`}>
                                <span style={dateHead}>
                                  <span>{fmtShortDay(d.date)}</span>
                                  {d.calendar_event_id != null && (
                                    <Link
                                      href={calendarEventOnDateHref(d.calendar_event_id, d.date, locale)}
                                      style={calendarLink}
                                      title={t('pt_slots_open_calendar')}
                                      aria-label={t('pt_slots_open_calendar')}
                                      data-testid={`pt-slots-calendar-${d.calendar_event_id}`}
                                    >
                                      <CalendarIcon size={12} />
                                    </Link>
                                  )}
                                  <span style={d.status === 'available' ? dateOk : dateBlocked}>
                                    {isPreBooked(d) ? t('pt_slots_status_pre_booked') : t(`pt_slots_status_${d.status}`)}
                                  </span>
                                </span>
                                {(d.booked_members ?? []).length > 0 && (
                                  <span style={dateMembers}>
                                    {(d.booked_members ?? []).map((m) => m.name).join(', ')}
                                  </span>
                                )}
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

        </>
      )}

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
        canWrite={canWrite}
        onChanged={async () => {
          apply(await apiFetch<PersonalTrainingSlots>(`/members/${memberId}/personal-training-slots`));
        }}
      />

      {overAllowance.map((o) => (
        <p key={o.professional_service_id} style={warn} role="status" data-testid="pt-slots-over-allowance">
          {t('pt_slots_over_allowance', { service: o.name, scheduled: o.scheduled, included: o.included })}
        </p>
      ))}

    </div>
  );
}

// #929: the card, the muted text, the column headings and the Book/Cancel pair
// are `components/formChrome.ts`'s — what stays here is the weekly grid itself.
const dim: React.CSSProperties = { ...cardMutedTextStyle, margin: '0 0 8px' };
const warn: React.CSSProperties = { color: 'var(--gd-status-warning, #a06000)', fontSize: 12, margin: '0 0 8px' };
const grid: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: 'repeat(7, minmax(120px, 1fr))',
  gap: 8, overflowX: 'auto', marginBottom: 12,
};
const column: React.CSSProperties = { minWidth: 120 };
const columnHeader: React.CSSProperties = { ...cardSubLabelStyle, marginBottom: 6, textAlign: 'center' };
const emptyCell: React.CSSProperties = { color: 'var(--gd-text-muted, #888)', fontSize: 12, textAlign: 'center', padding: '8px 0' };
// #4389: the card, its text and the blocked variant follow the Theme — a card
// with no free date takes the app background (never a white of its own) and a
// dashed edge, so it stays distinct on a dark theme as on a light one.
const slotCard: React.CSSProperties = {
  ...innerCardStyle, padding: 0, marginBottom: 6, color: 'var(--gd-text, #1a1a1a)',
};
const slotCardBlocked: React.CSSProperties = {
  ...slotCard, background: 'var(--gd-app-bg, #fafafa)', borderStyle: 'dashed',
};
const pickRow: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px 0', cursor: 'pointer',
};
const slotButton: React.CSSProperties = {
  display: 'block', width: '100%', textAlign: 'left', background: 'none',
  border: 'none', padding: '2px 8px 6px', cursor: 'pointer', font: 'inherit', color: 'inherit',
};
const slotTime: React.CSSProperties = { fontSize: 13, fontWeight: 600 };
const slotMeta: React.CSSProperties = { fontSize: 12, color: 'var(--gd-text-secondary, #666)' };
const countFull: React.CSSProperties = { fontSize: 11, color: 'var(--gd-status-success, #2e7d32)', marginTop: 2 };
const countPartial: React.CSSProperties = { fontSize: 11, color: 'var(--gd-status-warning, #a06000)', marginTop: 2 };
const dateList: React.CSSProperties = {
  listStyle: 'none', margin: 0, padding: '0 8px 8px', borderTop: '1px solid var(--gd-card-border, #e8e8ed)',
};
const dateRow: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 1, fontSize: 11, padding: '2px 0',
};
const dateHead: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6 };
const calendarLink: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', color: 'var(--gd-link, #555)', textDecoration: 'none',
};
const dateMembers: React.CSSProperties = { color: 'var(--gd-text-secondary, #555)', overflowWrap: 'anywhere' };
const dateOk: React.CSSProperties = { color: 'var(--gd-status-success, #2e7d32)' };
const dateBlocked: React.CSSProperties = { color: 'var(--gd-text-muted, #888)' };
