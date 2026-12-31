'use client';

import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime, type GymFormatSettings } from '@/lib/gymFormat';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormLabel, FormInput } from '@/components/CrudModal';
import { destructiveActionColors, primaryActionColors } from '@/components/ui';
import { toDateTimeLocal, EVENT_TYPES, type CalendarEventForm } from './CalendarEventModal';
import { EventImageControl } from './EventImageControl';
import { EventPanelHeader, eventPanelSurfaceStyle } from './EventPanelChrome';
import { CalendarEventHeader, CalendarEventInfoCard } from './CalendarEventDetails';
import { customEventView } from './calendarEventView';
import { EventParticipantsSection, useEventBookings, type ParticipantsEvent } from './EventParticipantsSection';
import { offeredServices } from '@/lib/participantSave';
import { EventLocationRadios } from '../../../components/EventLocationRadios';
import { centerForLocation, spaceForLocation, toEventLocationType } from '../../../lib/eventLocation';
import { useApiClient } from '@/lib/apiClient';
import { useLocale } from 'next-intl';
import { MultilingualTextControl } from '@/components/MultilingualTextControl';
import {
  localizedText, pickTextLocale, textValues, toMultilingualTexts,
  type MultilingualField, type MultilingualLocale, type MultilingualTexts,
} from '@/lib/multilingualText';
import { inputControlColors } from '@/components/formChrome';
import { WAITLIST_MODES, type WaitlistMode } from '@/lib/waitlistModes';
import { IntensityFlames } from '@/components/IntensityFlames';
import { IntensitySlider } from '../activity-types/IntensitySlider';
import { eventIntensityLevel } from '@/lib/eventIntensity';
import {
  clearActivityDefaults, isStandalone, standaloneFormError, withCenter, withCenterTrainers, withEventType, withSpace,
} from './standaloneEventForm';

/** #4062: a form's Name (`title`) and Description as the multilingual texts they are. */
function formTexts(form: CalendarEventForm): MultilingualTexts {
  return { ...toMultilingualTexts(form.title, form.description, null), ...(form.tr ? { tr: form.tr } : {}) };
}

interface ActivityType {
  id: number; name: string; color: string | null;
  duration_minutes: number;
  max_capacity: number | null;
  default_space_id: number | null;
  default_trainer_membership_id: number | null;
  /** #3742 */
  location_type?: string | null;
}
interface Space { id: number; name: string; center_id?: number | null; capacity?: number | null }
interface Center { id: number; name: string }
interface Trainer { gym_membership_id: number; name: string }
interface ProfessionalService { id: number; name: string; status: 'active' | 'inactive'; booking_type?: string | null }

/**
 * #4576 — a stored standalone event as its participants section reads it: the
 * event's own capacity, Waitlist and service list (never an Activity's).
 */
export interface EventParticipation extends ParticipantsEvent {
  status: string;
  eligible_professional_services: { id: number; name: string }[];
}

export interface EventMeta {
  created_by: string | null;
  created_at: string | null;
  modified_by: string | null;
  modified_at: string | null;
  deleted_by: string | null;
  deleted_at: string | null;
}

/** #1765 — a standalone event's own image, as the API reports it. */
export interface EventImageInfo {
  image_url: string | null;
  effective_image_url: string | null;
  modified_at: string | null;
}

interface Props {
  open: boolean;
  editing: { id: number; meta: EventMeta; image: EventImageInfo; participation?: EventParticipation | null } | null;
  initialForm: CalendarEventForm;
  activityTypes: ActivityType[];
  spaces: Space[];
  centers: Center[];
  trainers: Trainer[];
  professionalServices: ProfessionalService[];
  onSave: (form: CalendarEventForm, image: Blob | null) => Promise<void>;
  /** The event's image changed on the server (edit mode). */
  onImageChanged: () => void;
  onDelete: () => Promise<void>;
  onClose: () => void;
  canWrite: boolean;
  /** #4576: a member was added to or removed from the event (the grid's occupancy). */
  onParticipantsChanged?: () => void;
}

const STATUSES = ['draft', 'scheduled', 'completed', 'cancelled'] as const;

type DeleteState = 'idle' | 'confirming' | 'deleting';

const selectStyle: React.CSSProperties = {
  ...inputControlColors,
  width: '100%', padding: '10px 12px', fontSize: 14, boxSizing: 'border-box',
  background: 'var(--gd-input-bg, #fff)',
  color: 'var(--gd-text, inherit)',
};

function MetaRow({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: '#888', textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 13, marginTop: 2 }}>{value}</div>
    </div>
  );
}

function formatDateTime(iso: string | null, s: GymFormatSettings): string | null {
  if (!iso) return null;
  return formatGymDateTime(iso, s);
}

export function EventDetailsPanel({
  open, editing, initialForm, activityTypes, spaces, centers, trainers, professionalServices,
  onSave, onImageChanged, onDelete, onClose, canWrite, onParticipantsChanged,
}: Props) {
  const t = useTranslations('calendar');
  const tAt = useTranslations('activity_types');
  const gymFormat = useGymFormatSettings();
  const [form, setForm] = useState<CalendarEventForm>(initialForm);
  const [saving, setSaving] = useState(false);
  const [deleteState, setDeleteState] = useState<DeleteState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [stagedImage, setStagedImage] = useState<Blob | null>(null);
  // #4576: the stored event's participants, through the section the Activity panel uses.
  const participation = editing?.participation ?? null;
  const participants = useEventBookings(open && participation ? participation.id : null);
  // #1891: an existing event opens read-only, in the layout the Activity panel uses; Edit opens the form.
  const [editMode, setEditMode] = useState(!editing);
  // #4062: the Name and Description show, and the form edits, the staff member's
  // language (else English, else the first with text); the globe opens every one.
  const locale = useLocale();
  const [textLocale, setTextLocale] = useState<Record<MultilingualField, MultilingualLocale>>({ name: 'en', description: 'en' });
  const textLabels = (f: MultilingualField) => {
    const name = t(f === 'name' ? 'event_title' : 'event_description');
    return {
      field: name, open: t('translations_open', { field: name }), title: t('translations_title', { field: name }),
      save: t('translations_save'), cancel: t('translations_cancel'), close: t('translations_close'),
    };
  };
  const setTexts = (next: MultilingualTexts) =>
    setForm((f) => ({ ...f, title: next.name, description: next.description, tr: next.tr }));

  useEffect(() => {
    if (open) {
      const texts = formTexts(initialForm);
      setTextLocale({
        name: pickTextLocale(textValues(texts, 'name'), locale),
        description: pickTextLocale(textValues(texts, 'description'), locale),
      });
      setStagedImage(null);
      setForm(initialForm);
      setError(null);
      setSaving(false);
      setDeleteState('idle');
      setEditMode(!editing);
    }
  }, [open, initialForm]);

  function field(key: keyof CalendarEventForm, value: any) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  // #2559: Center comes first and the Spaces offered follow it; a Space the
  // chosen Center does not hold is cleared when the Center changes, and (#4544)
  // a Space chosen with no Center gives the event its Center.
  const visibleSpaces = spaces.filter((sp: any) =>
    !form.center_id || sp.center_id == null || String(sp.center_id) === form.center_id || String(sp.id) === form.space_id);
  // #4544: set once staff change the Center here, so a trainer the new Center
  // does not hold is cleared — a stored event opened for editing keeps its own.
  const [centerTouched, setCenterTouched] = useState(false);
  useEffect(() => { if (open) setCenterTouched(false); }, [open, initialForm]);
  function onCenterChange(centerId: string) {
    setCenterTouched(true);
    setForm((f) => withCenter(f, centerId, spaces));
  }
  function onSpaceChange(spaceId: string) {
    if (!form.center_id) setCenterTouched(true);
    setForm((f) => withSpace(f, spaceId, spaces));
  }

  // #3742 stage 2: the Trainers offered are those linked to the chosen Center
  // (`GET /trainers?center_id=`, #3738's one fragment); with no Center (none
  // chosen, or Online) every assignable trainer. A trainer already selected
  // stays listed, so the select never reads as empty for a stored value.
  const { apiFetch } = useApiClient();
  const [centerTrainers, setCenterTrainers] = useState<typeof trainers | null>(null);
  useEffect(() => {
    const centerId = form.center_id;
    setCenterTrainers(null);
    if (!open || !centerId) return;
    let live = true;
    apiFetch<typeof trainers>(`/trainers?center_id=${encodeURIComponent(centerId)}`)
      .then((list) => {
        if (!live) return;
        setCenterTrainers(list);
        if (centerTouched) setForm((f) => withCenterTrainers(f, list));
      })
      .catch(() => { if (live) setCenterTrainers(null); });
    return () => { live = false; };
  }, [open, form.center_id]);
  const offeredTrainers = form.center_id && centerTrainers
    ? [
        ...centerTrainers,
        ...trainers.filter((tr) => String(tr.gym_membership_id) === form.trainer_membership_id
          && !centerTrainers.some((c) => c.gym_membership_id === tr.gym_membership_id)),
      ]
    : trainers;

  const selectedActivityType = form.activity_type_id
    ? activityTypes.find((at) => String(at.id) === form.activity_type_id) ?? null
    : null;

  function onActivityTypeChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const id = e.target.value;
    // #4544: back to a standalone event — nothing the Activity filled in stays.
    if (!id) { setForm(clearActivityDefaults); return; }
    field('activity_type_id', id);
    const at = activityTypes.find((a) => String(a.id) === id);
    if (!at) return;
    if (at.color) field('color', at.color);
    // #3742: the event is held where its Activity is, by default.
    const location = toEventLocationType(at.location_type);
    field('location_type', location);
    if (location === 'online') { field('space_id', ''); field('center_id', ''); }
    else if (at.default_space_id) field('space_id', String(at.default_space_id));
    if (at.default_trainer_membership_id) field('trainer_membership_id', String(at.default_trainer_membership_id));
    if (form.starts_at && at.duration_minutes) {
      const start = new Date(form.starts_at);
      if (!isNaN(start.getTime())) {
        field('ends_at', toDateTimeLocal(new Date(start.getTime() + at.duration_minutes * 60000)));
      }
    }
  }

  async function handleSave() {
    if (!form.title.trim()) { setError(t('error_title_required')); return; }
    if (!form.all_day && form.starts_at && form.ends_at && new Date(form.ends_at) <= new Date(form.starts_at)) {
      setError(t('error_end_before_start')); return;
    }
    const standaloneError = standaloneFormError(form);
    if (standaloneError) { setError(t(standaloneError as any)); return; }
    setSaving(true); setError(null);
    try { await onSave(form, stagedImage); }
    catch (err: any) { setError(err.message ?? t('error_generic')); }
    finally { setSaving(false); }
  }

  async function handleConfirmDelete() {
    setDeleteState('deleting');
    try { await onDelete(); }
    catch (err: any) { setError(err.message ?? t('error_generic')); setDeleteState('idle'); }
  }

  if (!open) return null;

  // #4544: a standalone event starts with no type; an entry naming an Activity
  // keeps the Public default it always had (what `handleSave` sends for it).
  const shownEventType = form.event_type || (form.activity_type_id ? 'public' : '');
  const isNew = !editing;
  const meta = editing?.meta ?? null;
  const busy = saving || deleteState === 'deleting';

  if (!isNew && !editMode) {
    const shownTexts = formTexts(initialForm);
    const shownTitle = localizedText(textValues(shownTexts, 'name'), locale) || initialForm.title;
    const shownDescription = localizedText(textValues(shownTexts, 'description'), locale);
    const view = customEventView(
      { ...initialForm, title: shownTitle },
      { activityTypes, spaces, centers, trainers: trainers, professionalServices },
      participation ? { enrolled: participants.enrolled.length, capacity: participation.effective_capacity } : undefined,
    );
    const btn: React.CSSProperties = { width: '100%', padding: '9px 0', borderRadius: 6, fontSize: 14, cursor: 'pointer' };
    return (
      <div style={eventPanelSurfaceStyle}>
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--gd-card-border, #e5e7eb)', flexShrink: 0 }}>
          <CalendarEventHeader view={view} onClose={onClose} />
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: '16px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <EventImageControl
            sessionId={editing!.id}
            basePath="/calendar-events"
            helpKey="event_image_help_standalone"
            effectiveUrl={editing!.image.effective_image_url}
            ownUrl={editing!.image.image_url}
            stamp={editing!.image.modified_at}
            canEdit={false}
            onChanged={onImageChanged}
            label={(key) => t(key as any)}
          />
          <CalendarEventInfoCard view={view} />
          {isStandalone(initialForm) && (
            <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div><span style={{ color: '#6b7280' }}>{tAt('label_intensity')}: </span>{eventIntensityLevel(initialForm.intensity_level) === null ? tAt('intensity_na') : (
                <IntensityFlames level={initialForm.intensity_level} label={t('intensity_value', { level: initialForm.intensity_level })} showValue />
              )}</div>
              <div><span style={{ color: '#6b7280' }}>{t('event_waitlist')}: </span>{t(`waitlist_mode_${initialForm.waitlist_mode}` as any)}</div>
            </div>
          )}
          {shownDescription.trim() && (
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 }}>
                {t('event_description')}
              </div>
              <div style={{ fontSize: 13, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{shownDescription}</div>
            </div>
          )}
          {/* #4576: the participants, `+ Add member` and the queue —
              the Activity panel's own section, over this event's own values. */}
          {participation && (
            <EventParticipantsSection
              event={participation}
              standalone
              bookings={participants}
              serviceOffer={participation.status === 'cancelled' ? [] : offeredServices(participation, professionalServices)}
              isCancelled={participation.status === 'cancelled'}
              canWrite={canWrite}
              onMutated={() => onParticipantsChanged?.()}
            />
          )}
          {meta && (
            <div style={{ paddingTop: 16, borderTop: '1px solid var(--gd-card-border, #e5e7eb)' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 12 }}>
                {t('metadata_section')}
              </div>
              <MetaRow label={t('metadata_created_by')} value={meta.created_by} />
              <MetaRow label={t('metadata_created_at')} value={formatDateTime(meta.created_at, gymFormat)} />
              <MetaRow label={t('metadata_updated_by')} value={meta.modified_by} />
              <MetaRow label={t('metadata_updated_at')} value={formatDateTime(meta.modified_at, gymFormat)} />
              <MetaRow label={t('metadata_deleted_by')} value={meta.deleted_by} />
              <MetaRow label={t('metadata_deleted_at')} value={formatDateTime(meta.deleted_at, gymFormat)} />
            </div>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 16px', borderTop: '1px solid var(--gd-card-border, #e5e7eb)', flexShrink: 0 }}>
          {canWrite && (
            <button onClick={() => setEditMode(true)} style={{ ...btn, border: 'none', ...primaryActionColors, fontWeight: 600 }}>
              {t('edit_event')}
            </button>
          )}
          <button onClick={onClose} style={{ ...btn, border: '1px solid #d1d5db', background: 'transparent' }}>
            {t('cancel')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={eventPanelSurfaceStyle}>
      {/* Header — #1892 stage 4: the chrome shared with the Activity session panel. */}
      <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--gd-card-border, #e5e7eb)', flexShrink: 0 }}>
        <EventPanelHeader title={isNew ? t('modal_create') : t('modal_edit')} onClose={onClose} />
      </div>

      {/* Body — scrollable */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px' }}>
        {error && (
          <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 6, background: '#fee2e2', color: '#991b1b', fontSize: 13 }}>
            {error}
          </div>
        )}

        {/* Delete confirmation */}
        {deleteState === 'confirming' && (
          <div style={{
            marginBottom: 16, padding: '14px', borderRadius: 8,
            border: '1px solid #fca5a5', background: '#fef2f2',
          }}>
            <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 4, color: '#991b1b' }}>{t('delete_confirm_title')}</div>
            <div style={{ fontSize: 13, color: '#b91c1c', marginBottom: 12 }}>{t('delete_confirm_message')}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => setDeleteState('idle')}
                style={{ flex: 1, padding: '7px 0', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', fontSize: 13, cursor: 'pointer' }}
              >
                {t('cancel')}
              </button>
              <button
                onClick={handleConfirmDelete}
                style={{ flex: 1, padding: '7px 0', borderRadius: 6, border: 'none', ...destructiveActionColors, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
              >
                {t('delete')}
              </button>
            </div>
          </div>
        )}

        {/* Form */}
        <FormLabel>{t('event_title')} *</FormLabel>
        {canWrite && !busy ? (
          <div style={{ marginBottom: 8 }}>
            <MultilingualTextControl id="event-title" field="name" texts={formTexts(form)} textLocale={textLocale.name}
              onChange={setTexts} labels={textLabels('name')} autoFocus inputStyle={textInputStyle} />
          </div>
        ) : (
          <FormInput value={localizedText(textValues(formTexts(form), 'name'), locale) || form.title} onChange={() => {}} disabled />
        )}

        <FormLabel>{t('event_activity_type')}</FormLabel>
        <select value={form.activity_type_id} onChange={onActivityTypeChange} style={selectStyle} disabled={!canWrite || busy}>
          <option value="">—</option>
          {activityTypes.map((at) => <option key={at.id} value={at.id}>{at.name}</option>)}
        </select>
        {selectedActivityType?.max_capacity != null && (
          <div style={{ fontSize: 12, color: '#6b7280', marginTop: 6 }}>
            {t('event_capacity')}: <strong>{selectedActivityType.max_capacity}</strong>
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
          <div style={{ flex: 1 }}>
            <FormLabel>{t('event_starts')}</FormLabel>
            <FormInput type={form.all_day ? 'date' : 'datetime-local'} value={form.starts_at}
              onChange={(e) => field('starts_at', e.target.value)} disabled={!canWrite || busy} />
          </div>
          <div style={{ flex: 1 }}>
            <FormLabel>{t('event_ends')}</FormLabel>
            <FormInput type={form.all_day ? 'date' : 'datetime-local'} value={form.ends_at}
              onChange={(e) => field('ends_at', e.target.value)} disabled={!canWrite || busy} />
          </div>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0 14px', cursor: 'pointer', fontSize: 14 }}>
          <input type="checkbox" checked={form.all_day} onChange={(e) => field('all_day', e.target.checked)} disabled={!canWrite || busy} />
          {t('event_all_day')}
        </label>

        {/* #3742 stage 2: Location, then the Center and Space it governs; an
            Online event holds neither. */}
        <FormLabel>{t('event_location')}</FormLabel>
        <EventLocationRadios
          name="custom-event-location"
          value={form.location_type}
          disabled={!canWrite || busy}
          onChange={(loc) => setForm((f) => ({
            ...f, location_type: loc,
            center_id: centerForLocation(loc, f.center_id),
            space_id: spaceForLocation(loc, f.space_id),
          }))}
        />

        <div style={{ marginTop: 12 }}><FormLabel>{t('event_center')}</FormLabel></div>
        <select value={form.center_id} onChange={(e) => onCenterChange(e.target.value)} style={selectStyle} disabled={!canWrite || busy || form.location_type === 'online'}>
          <option value="">—</option>
          {centers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>

        <div style={{ marginTop: 12 }}><FormLabel>{t('event_space')}</FormLabel></div>
        <select value={form.space_id} onChange={(e) => onSpaceChange(e.target.value)} style={selectStyle} disabled={!canWrite || busy || form.location_type === 'online'}>
          <option value="">—</option>
          {visibleSpaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>

        <div style={{ marginTop: 12 }}><FormLabel>{t('event_trainer')}</FormLabel></div>
        <select value={form.trainer_membership_id} onChange={(e) => field('trainer_membership_id', e.target.value)} style={selectStyle} disabled={!canWrite || busy}>
          <option value="">—</option>
          {offeredTrainers.map((tr) => <option key={tr.gym_membership_id} value={tr.gym_membership_id}>{tr.name}</option>)}
        </select>

        {/* #2559: the event type replaces the standalone Professional service field. */}
        <div style={{ marginTop: 12 }}><FormLabel>{t('event_type')}</FormLabel></div>
        <div role="radiogroup" aria-label={t('event_type')} style={{ display: 'flex', flexWrap: 'wrap', gap: 14, marginBottom: 8 }}>
          {EVENT_TYPES.map((ty) => (
            <label key={ty} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, cursor: 'pointer' }}>
              <input type="radio" name="event_type" checked={shownEventType === ty}
                onChange={() => setForm((f) => withEventType(f, ty))} disabled={!canWrite || busy} />
              {t(`event_type_${ty}`)}
            </label>
          ))}
        </div>
        {shownEventType === '' ? null : shownEventType !== 'professional_services' ? (
          <>
            <FormLabel>{t('event_max_capacity')}</FormLabel>
            <FormInput type="number" min={1} value={form.capacity}
              onChange={(e) => field('capacity', e.target.value)} disabled={!canWrite || busy} />
          </>
        ) : (
          <>
            <FormLabel>{t('event_professional_services')}</FormLabel>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
              {professionalServices
                .filter((ps) => ps.status === 'active' || form.eligible_professional_service_ids.includes(String(ps.id)))
                .map((ps) => {
                  const id = String(ps.id);
                  const checked = form.eligible_professional_service_ids.includes(id);
                  return (
                    <label key={ps.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, cursor: 'pointer' }}>
                      <input type="checkbox" checked={checked} disabled={!canWrite || busy || (ps.status !== 'active' && !checked)}
                        onChange={(e) => field('eligible_professional_service_ids',
                          e.target.checked
                            ? [...form.eligible_professional_service_ids, id]
                            : form.eligible_professional_service_ids.filter((x) => x !== id))} />
                      {ps.name}
                    </label>
                  );
                })}
            </div>
          </>
        )}

        {/* #4544: a standalone event sets its own intensity and Waitlist, the
            occurrence fields an Activity would otherwise give it; with an
            Activity chosen the Activity's apply, as before. */}
        {isStandalone(form) && (
          <>
            <div style={{ marginTop: 12 }}><FormLabel>{tAt('label_intensity')}</FormLabel></div>
            <IntensitySlider
              id="custom-event-intensity"
              value={form.intensity_level}
              onChange={(v) => field('intensity_level', v)}
              naLabel={tAt('intensity_na')}
              ariaLabel={tAt('label_intensity')}
            />
            <div style={{ marginTop: 12 }}><FormLabel>{t('event_waitlist')}</FormLabel></div>
            <select value={form.waitlist_mode} onChange={(e) => field('waitlist_mode', e.target.value as WaitlistMode)}
              style={selectStyle} disabled={!canWrite || busy}>
              {WAITLIST_MODES.map((m) => <option key={m} value={m}>{t(`waitlist_mode_${m}` as any)}</option>)}
            </select>
            <div style={{ fontSize: 12, color: '#6b7280', marginTop: 4 }}>{t(`waitlist_mode_hint_${form.waitlist_mode}` as any)}</div>
          </>
        )}

        <div style={{ marginTop: 12 }}><FormLabel>{t('event_status')}</FormLabel></div>
        <select value={form.status} onChange={(e) => field('status', e.target.value)} style={selectStyle} disabled={!canWrite || busy}>
          {/* #4498: `not_used` is the cleanup job's verdict — shown when stored, never offered. */}
          {(form.status === 'not_used' ? [...STATUSES, 'not_used' as const] : STATUSES).map((s) => <option key={s} value={s}>{t(`status_${s}`)}</option>)}
        </select>

        <div style={{ marginTop: 12 }}><FormLabel>{t('event_color')}</FormLabel></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
          <input type="color" value={form.color || '#3b82f6'} onChange={(e) => field('color', e.target.value)}
            disabled={!canWrite || busy} style={{ width: 36, height: 32, border: 'none', cursor: 'pointer', padding: 0 }} />
          <button onClick={() => field('color', '')} disabled={busy}
            style={{ fontSize: 12, color: '#6b7280', background: 'none', border: 'none', cursor: 'pointer' }}>
            {t('color_clear')}
          </button>
        </div>

        <FormLabel>{t('event_image')}</FormLabel>
        <div style={{ marginBottom: 12 }}>
          <EventImageControl
            sessionId={editing ? editing.id : null}
            basePath="/calendar-events"
            helpKey="event_image_help_standalone"
            effectiveUrl={editing ? editing.image.effective_image_url : null}
            ownUrl={editing ? editing.image.image_url : null}
            stamp={editing?.image.modified_at}
            canEdit={canWrite && !busy}
            onChanged={onImageChanged}
            staged={stagedImage}
            onStage={isNew ? setStagedImage : undefined}
            label={(key) => t(key as any)}
          />
        </div>

        <FormLabel>{t('event_description')}</FormLabel>
        {canWrite && !busy ? (
          <div style={{ marginBottom: 8 }}>
            <MultilingualTextControl id="event-description" field="description" texts={formTexts(form)} textLocale={textLocale.description}
              onChange={setTexts} labels={textLabels('description')} inputStyle={textInputStyle} />
          </div>
        ) : (
          <textarea
            value={localizedText(textValues(formTexts(form), 'description'), locale)}
            readOnly
            rows={3}
            disabled
            style={{ ...textInputStyle, resize: 'vertical', fontFamily: 'inherit', marginBottom: 8 }}
          />
        )}

        {/* Metadata */}
        {meta && (
          <div style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--gd-card-border, #e5e7eb)' }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 12 }}>
              {t('metadata_section')}
            </div>
            <MetaRow label={t('metadata_created_by')} value={meta.created_by} />
            <MetaRow label={t('metadata_created_at')} value={formatDateTime(meta.created_at, gymFormat)} />
            <MetaRow label={t('metadata_updated_by')} value={meta.modified_by} />
            <MetaRow label={t('metadata_updated_at')} value={formatDateTime(meta.modified_at, gymFormat)} />
            <MetaRow label={t('metadata_deleted_by')} value={meta.deleted_by} />
            <MetaRow label={t('metadata_deleted_at')} value={formatDateTime(meta.deleted_at, gymFormat)} />
          </div>
        )}
      </div>

      {/* Footer actions */}
      {deleteState !== 'confirming' && (
        <div style={{
          display: 'flex', flexDirection: 'column', gap: 8,
          padding: '12px 16px', borderTop: '1px solid var(--gd-card-border, #e5e7eb)', flexShrink: 0,
        }}>
          {canWrite && (
            <button
              onClick={handleSave}
              disabled={busy}
              style={{ width: '100%', padding: '9px 0', borderRadius: 6, border: 'none', ...primaryActionColors, fontSize: 14, fontWeight: 600, cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? 0.7 : 1 }}
            >
              {saving ? t('saving') : (isNew ? t('save_changes') : t('save_changes'))}
            </button>
          )}
          {!isNew && canWrite && (
            <button
              onClick={() => setDeleteState('confirming')}
              disabled={busy}
              style={{ width: '100%', padding: '9px 0', borderRadius: 6, border: '1px solid #fca5a5', background: 'transparent', color: '#dc2626', fontSize: 14, cursor: busy ? 'not-allowed' : 'pointer' }}
            >
              {t('delete_event')}
            </button>
          )}
          <button
            onClick={() => { if (isNew) onClose(); else { setForm(initialForm); setError(null); setEditMode(false); } }}
            disabled={busy}
            style={{ width: '100%', padding: '9px 0', borderRadius: 6, border: '1px solid #d1d5db', background: 'transparent', fontSize: 14, cursor: busy ? 'not-allowed' : 'pointer' }}
          >
            {t('cancel')}
          </button>
        </div>
      )}
    </div>
  );
}

/** #4062: the Name and Description controls' box (the panel's own input look). */
const textInputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #ccc', fontSize: 14, boxSizing: 'border-box',
};
