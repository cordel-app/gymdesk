'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { serviceOccupancyLabel, serviceNameWithCapacity, type ServiceCapacityRow } from '@/lib/serviceCapacity';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import {
  cardSurfaceStyle, destructiveActionColors, destructiveSoftActionColors, primaryActionColors, primaryBtnSmall,
  secondaryActionColors,
} from '@/components/ui';
import {
  formControlStyle, formErrorStyle, formFieldLabelStyle, formHelpTextStyle, inlineActionsRowStyle,
  secondaryBtnSmall,
} from '@/components/formChrome';
import { CommunicationIconPicker } from '@/components/CommunicationIconPicker';
import type { CommunicationIconId } from '@/components/communicationIcons';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { gymInputValue } from '@/lib/gymZoneTime';
import { formatGymDate, formatGymTime, type GymFormatSettings } from '@/lib/gymFormat';
import { CalendarStatusBadge } from '@/components/CalendarStatusBadge';
import { WAITLIST_MODES, waitlistModeClosesQueue, type WaitlistMode } from '@/lib/waitlistModes';
import { EventImageControl } from './EventImageControl';
import { EventParticipantsSection, useEventBookings } from './EventParticipantsSection';
import { listNameBadgeStyle } from '@/components/listChrome';
import { offeredServices } from '@/lib/participantSave';
import { eventPanelSurfaceStyle } from './EventPanelChrome';
import { CalendarEventHeader, CalendarEventInfoCard, DetailRow } from './CalendarEventDetails';
import { sessionEventView } from './calendarEventView';
import { EventLocationRadios } from '../../../components/EventLocationRadios';
import { IntensitySlider } from '../activity-types/IntensitySlider';
import { intensityText } from '../activity-types/activityProfile';
import { centerForLocation, spaceForLocation, toEventLocationType, type EventLocationType } from '../../../lib/eventLocation';

interface ClassSession {
  id: number;
  class_type_name: string;
  starts_at: string;
  ends_at: string;
  /** #193: the scheduled trainer — the occurrence's own configuration, and what Edit writes. */
  trainer_membership_id: number | null;
  trainer_name: string | null;
  /** #193: who is actually covering it, set through `PUT /:id/effective-trainer`. */
  effective_trainer_name: string | null;
  space_id: number | null;
  space_name: string | null;
  /** #4627: the Space's configured maximum capacity, `null` when it has none. */
  space_capacity?: number | null;
  /** #4608: Public / Private / Requires Professional Services, as the API decides it. */
  access_mode?: 'public' | 'private' | 'professional_services' | null;
  /**
   * #3833: the occurrence's own intensity (1–5, null = not set), copied from
   * its Activity when created and edited here without touching the Activity.
   */
  intensity_level?: number | null;
  /** #3742: physical (default) or online. */
  location_type?: string | null;
  center_id: number | null;
  center_name?: string | null;
  /**
   * #647: the occurrence's single Professional Service, inherited from the
   * Activity Type. Read-only here — #980's `Q1 multi` makes it a multi-valued
   * relation in a later stage, and it is modelled once with #973's.
   */
  professional_service_name: string | null;
  effective_capacity: number;
  /**
   * #980 stage 2: the occurrence's *own* Waitlist setting, `null` while it
   * still follows its Activity Type's. The pair is what lets the card say
   * which of the two the member is actually subject to, and the reason Save
   * compares the draft against `effective_waitlist_mode` rather than this one
   * — re-saving an untouched form must not quietly stop the occurrence
   * inheriting.
   */
  waitlist_mode: WaitlistMode | null;
  effective_waitlist_mode: WaitlistMode;
  /**
   * #980 stage 3: the occurrence's **effective** Eligible Professional
   * Services — its own list while `eligible_services_override` is set, the
   * Activity Type's otherwise (#973 stage 1). An empty effective list means
   * any member may book. Save compares the draft against this effective list,
   * for the same reason the Waitlist compares against the effective mode.
   */
  eligible_services_override: boolean;
  eligible_professional_services: { id: number; name: string }[];
  /** #1984: each offered service's own capacity and occupancy, as the API reports them. */
  services?: ServiceCapacityRow[];
  booked_count: number;
  status: string;
  /**
   * #977 — the event's execution status as the API derives it: `scheduled`,
   * `not_used` (it ended with nobody booked), `completed` or `cancelled`.
   * Read, never re-derived: the panel must not be able to call a slot unused
   * that the calendar beside it calls scheduled.
   */
  execution_status: 'scheduled' | 'not_used' | 'completed' | 'cancelled' | null;
  /** #1382 — the event's own image override, its Activity's, and the one the API says to show. */
  image_url: string | null;
  activity_image_url: string | null;
  effective_image_url: string | null;
  modified_at: string | null;
}

interface Space { id: number; name: string; status?: string; center_id?: number | null }
interface Trainer { gym_membership_id: number; name: string }
interface CenterOption { id: number; name: string }
interface ProfessionalServiceOption { id: number; name: string; status: 'active' | 'inactive'; max_capacity?: number | null; min_participants?: number | null; display_name?: string | null; booking_type?: string | null }

interface Props {
  sessionId: number;
  /** #3096: open straight in Edit details (Home's calendar icon). */
  startInEdit?: boolean;
  onClose: () => void;
  onMutated: () => void; // refetch calendar after cancel / time change
  canWrite: boolean;
  /**
   * #980 §6/§7: the lookups the Edit mode selects from. They are the page's
   * own `/spaces` and `/trainers` reads rather than a second fetch of each
   * from inside the panel — the calendar already holds both for its filter
   * bar and its event form.
   */
  spaces: Space[];
  trainers: Trainer[];
  /** #3742 stage 2: the gym's Centers (the page's own `/centers` read), for the occurrence's Center. */
  centers?: CenterOption[];
  /** #980 stage 3: the gym's Professional Services, the page's own `/professional-services` read. */
  professionalServices: ProfessionalServiceOption[];
}

const panelStyle: React.CSSProperties = {
  ...eventPanelSurfaceStyle, overflowY: 'auto',
  padding: 24, gap: 20,
};

const sectionLabel: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, color: '#6b7280',
  textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8,
};

// #4230: the Theme's Card Background (`cardSurfaceStyle`), never `--gd-bg`.
const cardStyle: React.CSSProperties = {
  ...cardSurfaceStyle,
  padding: '12px 14px',
};

const btnBase: React.CSSProperties = {
  padding: '7px 14px', borderRadius: 6, fontSize: 13,
  fontWeight: 600, cursor: 'pointer',
  // #4230: a transparent 1px border so a filled action and a Secondary one (which
  // carries a visible border) are the same height side by side.
  border: '1px solid transparent',
};

// #481: staff-override-able access-hook rejections (eligibility + entitlement).
// Mirrors the existing over-capacity "book anyway" pattern below — on one of
// these, offer a confirm-and-retry with `override_eligibility: true` rather
// than a hard failure toast.
// `allowance_exhausted` is gone with Included Services (#635 stage 4): a plan no
// longer caps bookings per activity type, so the gates that can reject are
// eligibility and center coverage. Since #973 stage 1 eligibility is about the
// Professional Services an activity names (`professional_service_required`),
// not a Membership Plan list.
/** Inline (not a modal) choice of the Professional Service a booking is charged to. */


// #979: the 409 codes the API answers when the trainer or space a cancellation
// freed has been taken by another session since. All four mean one thing to
// somebody reactivating an event — the slot is no longer theirs — so they share
// a line rather than needing four of their own.
const SLOT_CONFLICT_CODES = [
  'slot_fully_occupied', 'slot_not_shareable', 'activity_not_shareable', 'sharing_not_authorized',
];

// The execution statuses with a `calendar.status_*` translation. next-intl has
// no locale fallback and no `defaultValue` option, so the label is decided
// before `t()` is called (CLAUDE.md) and anything else shows its raw value.
const EXECUTION_STATUS_KEYS = ['scheduled', 'not_used', 'completed', 'cancelled', 'draft'];

function fmt(iso: string, s: GymFormatSettings) {
  return formatGymDate(iso, s);
}

function fmtTime(iso: string, s: GymFormatSettings) {
  return formatGymTime(iso, s);
}


export function ClassSessionDetailPanel({
  sessionId, onClose, onMutated, canWrite, spaces, trainers, professionalServices, startInEdit, centers = [],
}: Props) {
  const t = useTranslations('calendar');
  const tAt = useTranslations('activity_types');
  // #2499: a service's own capacity beside its name (never typed on the event).
  const svcLabel = (svc: ProfessionalServiceOption) =>
    serviceNameWithCapacity(svc.display_name || svc.name, svc, (key, values) => tAt(key as any, values as any));
  const gymFormat = useGymFormatSettings();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const { flags } = useFeatureFlags();
  // #1391: its own feature key and write level (a Nutritionist can send though
  // the Calendar is read-only for them); the API enforces both again.
  const { canWrite: roleCanCommunicate } = useModuleAccess('CALENDAR', 'calendar.staff_communications');
  const [showCommunication, setShowCommunication] = useState(false);
  const [commTitle, setCommTitle] = useState('');
  const [commMessage, setCommMessage] = useState('');
  const [commIcon, setCommIcon] = useState<CommunicationIconId | null>(null);
  const [sendingComm, setSendingComm] = useState(false);
  const [commError, setCommError] = useState<string | null>(null);

  const [session, setSession] = useState<ClassSession | null>(null);
  // #4576: the participants are the shared section's, loaded by its hook.
  const participants = useEventBookings(sessionId);
  const { enrolled, waitlist, reload: reloadBookings } = participants;
  const [loading, setLoading] = useState(true);

  // #977 — Mark as completed flow (§4/§11): a past event with bookings is
  // never completed automatically, so this is the explicit confirmation.
  const [showCompleteConfirm, setShowCompleteConfirm] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);


  // #979 — Reactivate flow (§1/§2): the one action a cancelled event offers.
  const [showReactivateConfirm, setShowReactivateConfirm] = useState(false);
  const [reactivating, setReactivating] = useState(false);
  const [reactivateError, setReactivateError] = useState<string | null>(null);

  // Cancel flow
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  // #980 §8 — Edit mode for the occurrence's own configuration (Trainer,
  // Space). The panel reads until `Edit` is chosen, exactly as an expanded
  // list card does (#797), and the draft lives here rather than in the info
  // card so Cancel can throw it away.
  const [editingDetails, setEditingDetails] = useState(false);
  const [draftTrainerId, setDraftTrainerId] = useState('');
  const [draftSpaceId, setDraftSpaceId] = useState('');
  const [draftIntensity, setDraftIntensity] = useState('');
  const [draftLocation, setDraftLocation] = useState<EventLocationType>('physical');
  const [draftCenterId, setDraftCenterId] = useState('');
  // #3742 stage 2: the Trainers linked to the draft's Center (#3738's
  // `GET /trainers?center_id=`); null = no Center chosen, or not loaded.
  const [centerTrainers, setCenterTrainers] = useState<Trainer[] | null>(null);
  useEffect(() => {
    setCenterTrainers(null);
    if (!editingDetails || !draftCenterId) return;
    let live = true;
    apiFetch<Trainer[]>(`/trainers?center_id=${encodeURIComponent(draftCenterId)}`)
      .then((list) => { if (live) setCenterTrainers(list); })
      .catch(() => { if (live) setCenterTrainers(null); });
    return () => { live = false; };
  }, [editingDetails, draftCenterId]);
  const [draftWaitlistMode, setDraftWaitlistMode] = useState<WaitlistMode>('disabled');
  const [draftEligibleIds, setDraftEligibleIds] = useState<Set<number>>(new Set());
  const [savingDetails, setSavingDetails] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  // §3 — Save asks first when it is about to empty the waiting list, and the
  // confirmation carries the live count. It is a step of this form rather than
  // a second overlay: the panel's own inline confirm shape (#979).
  const [confirmDisableWaitlist, setConfirmDisableWaitlist] = useState(false);

  // Change time flow
  const [showChangeTime, setShowChangeTime] = useState(false);
  const [newStartsAt, setNewStartsAt] = useState('');
  const [newEndsAt, setNewEndsAt] = useState('');
  const [savingTime, setSavingTime] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s] = await Promise.all([
        apiFetch<ClassSession>(`/class-sessions/${sessionId}`),
        reloadBookings(),
      ]);
      setSession(s);
    } catch (err: any) {
      toast(err.message ?? 'Failed to load session');
    } finally {
      setLoading(false);
    }
  }, [sessionId, apiFetch, toast, reloadBookings]);

  useEffect(() => { load(); }, [load]);

  // ── Cancel event ──────────────────────────────────────────────────────────
  async function handleCancel() {
    // #1666: an ended event is only re-statused — no reason, no notification.
    if (!hasEnded && !cancelReason.trim()) return;
    setCancelling(true);
    try {
      await apiFetch(`/class-sessions/${sessionId}/cancel`, {
        method: 'POST',
        body: JSON.stringify(hasEnded ? {} : { cancellation_reason: cancelReason }),
      });
      onMutated();
      onClose();
    } catch (err: any) {
      toast(err.message ?? 'Failed to cancel event');
    } finally {
      setCancelling(false);
    }
  }

  // ── Reactivate event ──────────────────────────────────────────────────────
  // #979 — undo a cancellation. Unlike `Cancel event`, which closes the panel,
  // this reloads and stays: §8 wants the status, the capacity, the enrolled
  // members and the waiting list to read as restored immediately, and those
  // are the very sections above this button. Nothing is re-booked — the
  // bookings were never cancelled with the event — so there is no second
  // request to make here.
  async function handleReactivate() {
    setReactivating(true);
    setReactivateError(null);
    try {
      await apiFetch(`/class-sessions/${sessionId}/reactivate`, { method: 'POST' });
      setShowReactivateConfirm(false);
      onMutated();
      await load();
    } catch (err: any) {
      const code = err?.body?.code;
      setReactivateError(
        code && SLOT_CONFLICT_CODES.includes(code) ? t('reactivate_blocked_slot')
        : code === 'not_cancelled' ? t('reactivate_blocked_not_cancelled')
        : err.message ?? t('error_generic'),
      );
    } finally {
      setReactivating(false);
    }
  }

  // ── Edit details (#980 stage 1) ────────────────────────────────────────────
  // Trainer and Space are the occurrence's own columns (migration 082), so
  // editing them here overrides the Activity Type's defaults for this one
  // occurrence and changes nothing on the Activity itself (§12).
  function openEditDetails() {
    if (!session) return;
    setDraftTrainerId(session.trainer_membership_id ? String(session.trainer_membership_id) : '');
    setDraftSpaceId(session.space_id ? String(session.space_id) : '');
    setDraftIntensity(session.intensity_level ? String(session.intensity_level) : '');
    setDraftLocation(toEventLocationType(session.location_type));
    setDraftCenterId(session.center_id ? String(session.center_id) : '');
    // Seeded from the *effective* mode, which is what the read-only card above
    // showed: an occurrence with no setting of its own is subject to its
    // Activity Type's, so that is the value staff are editing away from.
    setDraftWaitlistMode(session.effective_waitlist_mode);
    // Seeded from the effective list for the same reason as the Waitlist.
    setDraftEligibleIds(new Set(session.eligible_professional_services.map((svc) => svc.id)));
    setDetailsError(null);
    setConfirmDisableWaitlist(false);
    setEditingDetails(true);
  }

  // #3096: Home's calendar icon opens the occurrence straight in edit mode, once.
  const startedInEditRef = useRef(false);
  useEffect(() => {
    if (!startInEdit || startedInEditRef.current || !session || !canWrite) return;
    startedInEditRef.current = true;
    openEditDetails();
  }); // eslint-disable-line react-hooks/exhaustive-deps

  function cancelEditDetails() {
    setEditingDetails(false);
    setDetailsError(null);
    setConfirmDisableWaitlist(false);
  }

  /**
   * The occurrence fields the draft would change, as the `PUT`'s body.
   *
   * Only a field the admin actually changed is sent: the `PUT` treats a
   * present key as an instruction to write it, and re-sending the stored space
   * would 400 on a space the gym has since deactivated — which is exactly the
   * value the panel must still be able to display.
   *
   * The Waitlist comparison is against the **effective** mode on purpose. The
   * column is nullable and `null` means "follow the Activity Type", so
   * comparing against the occurrence's own value would write the inherited
   * mode onto the occurrence the first time anybody saved the form for an
   * unrelated reason, silently ending that inheritance.
   */
  function detailsPayload(current: ClassSession): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    const nextTrainer = draftTrainerId ? Number(draftTrainerId) : null;
    const nextSpace   = spaceForLocation(draftLocation, draftSpaceId) ? Number(draftSpaceId) : null;
    // #3742: Online clears the Space and (stage 2) the Center; the API refuses
    // either beside it. A physical occurrence sends a changed Center.
    if (draftLocation !== toEventLocationType(current.location_type)) body.location_type = draftLocation;
    const nextCenter = centerForLocation(draftLocation, draftCenterId) ? Number(draftCenterId) : null;
    if (draftLocation !== 'online' && nextCenter !== null && nextCenter !== (current.center_id ?? null)) {
      body.center_id = nextCenter;
    }
    if (nextTrainer !== (current.trainer_membership_id ?? null)) body.trainer_membership_id = nextTrainer;
    if (nextSpace   !== (current.space_id ?? null))              body.space_id              = nextSpace;
    // #3833: only a changed intensity is sent; the Activity's stays as it is.
    const nextIntensity = draftIntensity ? Number(draftIntensity) : null;
    if (nextIntensity !== (current.intensity_level ?? null))     body.intensity_level       = nextIntensity;
    if (draftWaitlistMode !== current.effective_waitlist_mode)   body.waitlist_mode         = draftWaitlistMode;
    // #980 stage 3 — only a changed set is sent, as an array of ids; the
    // occurrence then owns that list (an empty one means any member may book).
    const currentEligible = current.eligible_professional_services.map((svc) => svc.id).sort((a, b) => a - b);
    const nextEligible = [...draftEligibleIds].sort((a, b) => a - b);
    if (currentEligible.join(',') !== nextEligible.join(',')) body.eligible_professional_service_ids = nextEligible;
    return body;
  }

  /**
   * The services the Eligible checkbox list offers: every one active for the
   * gym, plus any the occurrence is already subject to that the gym has since
   * switched off — rendered disabled so the stored value still reads
   * correctly (#986's rule).
   */
  function eligibleServiceOptions(current: ClassSession): ProfessionalServiceOption[] {
    const active = professionalServices.filter((svc) => svc.status === 'active');
    const activeIds = new Set(active.map((svc) => svc.id));
    const storedInactive = current.eligible_professional_services
      .filter((svc) => !activeIds.has(svc.id))
      .map((svc) => ({ id: svc.id, name: svc.name, status: 'inactive' as const, max_capacity: (svc as any).max_capacity, min_participants: (svc as any).min_participants }));
    return [...active, ...storedInactive];
  }

  /**
   * §3 — is this save the one that closes the waiting list? Only a move *to*
   * `disabled` is, and only while the occurrence is not already there;
   * `closed` keeps everybody's place and needs no warning.
   */
  function saveClosesWaitlist(current: ClassSession): boolean {
    return waitlistModeClosesQueue(draftWaitlistMode)
      && !waitlistModeClosesQueue(current.effective_waitlist_mode);
  }

  async function handleSaveDetails() {
    if (!session) return;
    const body = detailsPayload(session);
    if (Object.keys(body).length === 0) { setEditingDetails(false); return; }

    // The confirmation is a step of Save rather than a control of its own, so
    // the admin sees the count before anything is written and `Cancel` leaves
    // the draft exactly as typed.
    if (saveClosesWaitlist(session) && !confirmDisableWaitlist) {
      setConfirmDisableWaitlist(true);
      setDetailsError(null);
      return;
    }

    setSavingDetails(true);
    setDetailsError(null);
    try {
      // §9: one request, so the UPDATE and the waiting list it empties are one
      // transaction — a failure leaves the occurrence exactly as it was rather
      // than half written.
      await apiFetch(`/class-sessions/${sessionId}`, { method: 'PUT', body: JSON.stringify(body) });
      setEditingDetails(false);
      setConfirmDisableWaitlist(false);
      onMutated();
      await load();
    } catch (err: any) {
      const code = err?.body?.code;
      setConfirmDisableWaitlist(false);
      setDetailsError(
        code && SLOT_CONFLICT_CODES.includes(code) ? t('details_blocked_slot')
        : err.message ?? t('error_generic'),
      );
    } finally {
      setSavingDetails(false);
    }
  }

  // ── Change time ───────────────────────────────────────────────────────────
  function openChangeTime() {
    if (!session) return;
    // #3951 stage 2: the form shows and sends the gym's local time, whatever the browser's zone.
    setNewStartsAt(gymInputValue(session.starts_at, gymFormat.time_zone));
    setNewEndsAt(gymInputValue(session.ends_at, gymFormat.time_zone));
    setShowChangeTime(true);
  }

  // #977 §11 — the explicit confirmation that the session took place. It
  // preserves every booking and every attendance record (the route writes the
  // event's status and nothing else), and who confirmed it and when is the
  // audit row's. The 400 it can answer is actionable rather than generic:
  // attendance still pending, or no trainer on the event.
  async function handleMarkCompleted() {
    if (completing) return;
    setCompleting(true);
    setCompleteError(null);
    try {
      await apiFetch(`/class-sessions/${sessionId}/complete`, { method: 'POST' });
      setShowCompleteConfirm(false);
      onMutated();
      await load();
    } catch (err: any) {
      setCompleteError(
        err?.body?.missing_trainer ? t('complete_blocked_trainer') : err.message ?? t('error_generic'),
      );
    } finally {
      setCompleting(false);
    }
  }

  async function handleSendCommunication() {
    if (!commTitle.trim() || !commMessage.trim()) {
      setCommError(t('communication_required'));
      return;
    }
    setSendingComm(true);
    setCommError(null);
    try {
      const res = await apiFetch<{ recipients: number }>(`/class-sessions/${sessionId}/communications`, {
        method: 'POST',
        body: JSON.stringify({ title: commTitle, message: commMessage, icon: commIcon }),
      });
      toast(res.recipients > 0 ? t('communication_sent', { count: res.recipients }) : t('communication_none'), 'success');
      setShowCommunication(false);
      setCommTitle('');
      setCommMessage('');
      setCommIcon(null);
    } catch (err: any) {
      setCommError(err?.message ?? t('communication_error'));
    } finally {
      setSendingComm(false);
    }
  }

  async function handleSaveTime() {
    setSavingTime(true);
    try {
      await apiFetch(`/class-sessions/${sessionId}`, {
        method: 'PUT',
        body: JSON.stringify({ starts_at: newStartsAt, ends_at: newEndsAt }),
      });
      setShowChangeTime(false);
      onMutated();
      await load();
    } catch (err: any) {
      toast(err.message ?? 'Failed to update time');
    } finally {
      setSavingTime(false);
    }
  }

  if (loading || !session) {
    return (
      <div style={panelStyle}>
        <div style={{ color: '#6b7280', fontSize: 14 }}>{loading ? 'Loading…' : 'Session not found.'}</div>
      </div>
    );
  }

  const isCancelled = session.status === 'cancelled';
  // #4542 stage 2: the services the event offers, each with its Booking Type.
  const serviceOffer = offeredServices(session, professionalServices);
  // #977 — the four execution statuses, read from the API. `scheduled` is
  // also what a past event with bookings reads until somebody confirms it
  // (§13), which is exactly when the action below is worth offering; a
  // `not_used` slot may still be completed deliberately, which is how
  // `Completed · 0 attendees` is reached (§5).
  const executionStatus = session.execution_status ?? session.status;
  const hasEnded = new Date(session.ends_at).getTime() <= Date.now();
  // #1382 — completion warns once, and only when somebody's attendance is unconfirmed.
  const unconfirmedCount = enrolled.filter((b) => b.attendance_status === 'pending').length;
  const canSendCommunication = roleCanCommunicate && flags['calendar.staff_communications'] !== false && flags['calendar'] !== false;
  // #1391 — Send communication to the attendees. Offered only when the feature
  // flag is on and the role may send; the API enforces both again, so hiding
  // this is convenience and not security.
  const communicationControl = (
    canSendCommunication && !isCancelled && (
              !showCommunication ? (
                <button
                  onClick={() => { setShowCommunication(true); setCommError(null); }}
                  style={{ ...btnBase, ...secondaryActionColors, textAlign: 'left' }}
                >
                  {t('send_communication')}
                </button>
              ) : (
                <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{t('communication_title')}</div>
                  <div style={{ fontSize: 12, color: '#6b7280' }}>{t('communication_hint')}</div>
                  <label style={formFieldLabelStyle} htmlFor="comm-title">{t('communication_title_label')}</label>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <CommunicationIconPicker value={commIcon} onChange={setCommIcon} disabled={sendingComm} />
                    <input
                      id="comm-title"
                      value={commTitle}
                      maxLength={120}
                      onChange={(e) => setCommTitle(e.target.value)}
                      style={formControlStyle}
                    />
                  </div>
                  <label style={formFieldLabelStyle} htmlFor="comm-message">{t('communication_message_label')}</label>
                  <textarea
                    id="comm-message"
                    value={commMessage}
                    maxLength={2000}
                    rows={4}
                    onChange={(e) => setCommMessage(e.target.value)}
                    style={{ ...formControlStyle, resize: 'vertical' }}
                  />
                  {commError && (
                    <div style={{ fontSize: 12, color: '#dc2626', fontWeight: 600 }}>{commError}</div>
                  )}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      onClick={handleSendCommunication}
                      disabled={sendingComm}
                      style={{ ...btnBase, ...primaryActionColors, flex: 1, opacity: sendingComm ? 0.6 : 1 }}
                    >
                      {sendingComm ? t('communication_sending') : t('communication_send')}
                    </button>
                    <button
                      onClick={() => { setShowCommunication(false); setCommError(null); }}
                      disabled={sendingComm}
                      style={{ ...btnBase, ...secondaryActionColors }}
                    >
                      {t('cancel')}
                    </button>
                  </div>
                </div>
              )
            )
  );

  const canMarkCompleted = canWrite && hasEnded
    && (executionStatus === 'scheduled' || executionStatus === 'not_used');
  const statusLabel = EXECUTION_STATUS_KEYS.includes(executionStatus)
    ? t(`status_${executionStatus}` as any)
    : executionStatus.toUpperCase();

  // #980 §6/§7 — what each lookup offers. A space is offered when it belongs
  // to this occurrence's own center and is active, which is the rule the route
  // enforces (`validateSessionRefs`); the value the occurrence already holds is
  // offered too, as a *disabled* option, so an occurrence sitting on a space
  // the gym has since deactivated still reads correctly instead of appearing
  // to have none. The same for a trainer whose role has changed since.
  const draftCenter = editingDetails ? (draftCenterId ? Number(draftCenterId) : null) : session.center_id;
  const selectableSpaces = spaces.filter((sp) =>
    (sp.status === undefined || sp.status === 'active')
    && (sp.center_id == null || draftCenter == null || sp.center_id === draftCenter));
  const spaceOptions = [
    ...selectableSpaces.map((sp) => ({ id: sp.id, name: sp.name, unavailable: false })),
    ...(session.space_id && !selectableSpaces.some((sp) => sp.id === session.space_id)
      ? [{ id: session.space_id, name: session.space_name ?? String(session.space_id), unavailable: true }]
      : []),
  ];
  const offeredTrainers = draftCenter != null && centerTrainers ? centerTrainers : trainers;
  const trainerOptions = [
    ...offeredTrainers.map((tr) => ({ gym_membership_id: tr.gym_membership_id, name: tr.name, unavailable: false })),
    ...(session.trainer_membership_id
      && !offeredTrainers.some((tr) => tr.gym_membership_id === session.trainer_membership_id)
      ? [{
          gym_membership_id: session.trainer_membership_id,
          name: session.trainer_name ?? String(session.trainer_membership_id),
          unavailable: true,
        }]
      : []),
  ];

  const view = sessionEventView(session, enrolled.length);

  return (
    <div style={panelStyle}>
      {/* Header — #1891: the shared header of both calendar panels. */}
      <CalendarEventHeader view={view} onClose={onClose} />

      {/* #1382 §3 — the image directly under the title: the event's own, else the Activity's. */}
      <EventImageControl
        sessionId={session.id}
        effectiveUrl={session.effective_image_url}
        ownUrl={session.image_url}
        stamp={session.modified_at}
        canEdit={canWrite && !isCancelled}
        onChanged={() => { onMutated(); void load(); }}
        label={(key) => t(key as any)}
      />

      {/* Info — #1891: the rows, capacity and status are the shared card; the
          waitlist / eligibility rows and the Edit controls are this kind's own. */}
      <CalendarEventInfoCard
        view={view}
        showRows={!editingDetails}
        extraRows={(
          <>
            {/* #3833 — the occurrence's own intensity, as a value. */}
            <DetailRow
              label={tAt('label_intensity')}
              value={intensityText(session.intensity_level, tAt('intensity_na'))}
            />
            {/* §3 — the Waitlist state, visible in the read-only card rather
                than only inside the form. `(inherited)` is a note on the
                value, not a fourth state: the occurrence's own column is NULL
                and what the member is subject to is the Activity Type's
                setting. */}
            <DetailRow
              label={t('event_waitlist')}
              value={`${t(`waitlist_mode_${session.effective_waitlist_mode}` as any)}${
                session.waitlist_mode == null ? ` (${t('waitlist_inherited')})` : ''}`}
            />
            {/* #980 stage 3 — who may book this occurrence, as a value. The
                chip says the list is the Activity Type's. */}
            <div style={{ fontSize: 13, marginBottom: 4 }}>
              <span style={{ color: '#6b7280' }}>{t('event_eligible_services')}: </span>
              {!session.eligible_services_override && (
                <span style={listNameBadgeStyle}>{t('eligible_services_inherited')}</span>
              )}
              {session.eligible_professional_services.length > 0 ? (
                <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
                  {session.eligible_professional_services.map((svc) => (
                    <li key={svc.id}>
                      {svc.name}
                      {(() => {
                        const cap = session.services?.find((x) => x.id === svc.id);
                        return cap ? (
                          <> — <span title={t('service_occupancy_title')} style={listNameBadgeStyle}>{serviceOccupancyLabel(cap)}</span></>
                        ) : null;
                      })()}
                    </li>
                  ))}
                </ul>
              ) : (
                <span> {t('eligible_services_any')}</span>
              )}
            </div>
          </>
        )}
        footer={editingDetails ? (
          <>
            {/* §3 — the confirmation, carrying the live waiting count. It
                appears above the form's own Save/Cancel rather than replacing
                them, so `Cancel` still means "leave the form" and the admin's
                draft is untouched either way. */}
            {confirmDisableWaitlist && (
              <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{t('waitlist_disable_confirm_title')}</div>
                <div style={{ fontSize: 12, color: '#6b7280' }}>{t('waitlist_disable_confirm_message')}</div>
                {waitlist.length > 0 && (
                  <div style={{ fontSize: 12, color: '#b45309', fontWeight: 600 }}>
                    {t('waitlist_disable_confirm_count', { count: waitlist.length })}
                  </div>
                )}
              </div>
            )}
            {detailsError && <p style={formErrorStyle}>{detailsError}</p>}
            <div style={inlineActionsRowStyle}>
              <button
                onClick={handleSaveDetails}
                disabled={savingDetails}
                style={{ ...primaryBtnSmall(), opacity: savingDetails ? 0.6 : 1 }}
              >
                {savingDetails ? t('saving')
                  : confirmDisableWaitlist ? t('waitlist_disable_confirm_action')
                  : t('save_changes')}
              </button>
              <button onClick={cancelEditDetails} disabled={savingDetails} style={secondaryBtnSmall}>
                {t('cancel')}
              </button>
            </div>
          </>
        ) : null}
      >
        {editingDetails && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 12 }}>
            <DetailRow label={t('event_professional_service')} value={session.professional_service_name} />
            <div>
              <span style={formFieldLabelStyle}>{t('event_location')}</span>
              <EventLocationRadios
                name="session-location"
                value={draftLocation}
                disabled={savingDetails}
                onChange={(loc) => {
                  setDraftLocation(loc);
                  setDraftCenterId(centerForLocation(loc, draftCenterId));
                  setDraftSpaceId(spaceForLocation(loc, draftSpaceId));
                }}
              />
            </div>
            <div>
              <label style={formFieldLabelStyle} htmlFor="session-center">{t('event_center')}</label>
              <select
                id="session-center"
                value={draftCenterId}
                onChange={(e) => {
                  const next = e.target.value;
                  setDraftCenterId(next);
                  // A Space of another Center is no longer one of the options.
                  const sp = spaces.find((x) => String(x.id) === draftSpaceId);
                  if (sp && sp.center_id != null && String(sp.center_id) !== next) setDraftSpaceId('');
                }}
                disabled={savingDetails || draftLocation === 'online'}
                style={formControlStyle}
              >
                <option value="">—</option>
                {centers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                {session.center_id && !centers.some((c) => c.id === session.center_id)
                  ? <option value={session.center_id} disabled>{session.center_name ?? String(session.center_id)}</option>
                  : null}
              </select>
            </div>
            <div>
              <label style={formFieldLabelStyle} htmlFor="session-space">{t('event_space')}</label>
              <select
                id="session-space"
                value={draftSpaceId}
                onChange={(e) => setDraftSpaceId(e.target.value)}
                disabled={savingDetails || draftLocation === 'online'}
                style={formControlStyle}
              >
                <option value="">—</option>
                {spaceOptions.map((sp) => (
                  <option key={sp.id} value={sp.id} disabled={sp.unavailable}>{sp.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={formFieldLabelStyle} htmlFor="session-trainer">{t('event_trainer')}</label>
              <select
                id="session-trainer"
                value={draftTrainerId}
                onChange={(e) => setDraftTrainerId(e.target.value)}
                disabled={savingDetails}
                style={formControlStyle}
              >
                <option value="">—</option>
                {trainerOptions.map((tr) => (
                  <option key={tr.gym_membership_id} value={tr.gym_membership_id} disabled={tr.unavailable}>
                    {tr.name}
                  </option>
                ))}
              </select>
            </div>
            {/* #3833 — this occurrence's intensity; the Activity's own value
                is never written from here. */}
            <div>
              <label style={formFieldLabelStyle} htmlFor="session-intensity">{tAt('label_intensity')}</label>
              <IntensitySlider
                id="session-intensity"
                value={draftIntensity}
                onChange={setDraftIntensity}
                naLabel={tAt('intensity_na')}
                ariaLabel={tAt('label_intensity')}
              />
            </div>
            {/* §3 — the Waitlist setting, as the three states the column
                actually has. Writing one overrides the Activity Type's
                default for this occurrence alone (§12), exactly as the trainer
                and the space above it do. */}
            <div>
              <label style={formFieldLabelStyle} htmlFor="session-waitlist">{t('event_waitlist')}</label>
              <select
                id="session-waitlist"
                value={draftWaitlistMode}
                onChange={(e) => {
                  setDraftWaitlistMode(e.target.value as WaitlistMode);
                  // A changed choice invalidates a confirmation the admin has
                  // already been shown — it was about the previous one.
                  setConfirmDisableWaitlist(false);
                }}
                disabled={savingDetails}
                style={formControlStyle}
              >
                {WAITLIST_MODES.map((m) => (
                  <option key={m} value={m}>{t(`waitlist_mode_${m}` as any)}</option>
                ))}
              </select>
              <p style={formHelpTextStyle}>{t(`waitlist_mode_hint_${draftWaitlistMode}` as any)}</p>
            </div>
            {/* #980 stage 3 §2 — the occurrence's own Eligible Professional
                Services (`Q1 multi`), as a checkbox list over the gym's own
                catalogue. Saving a changed set makes it this occurrence's and
                leaves the Activity Type's list alone (§12). */}
            <div>
              <span style={formFieldLabelStyle}>{t('event_eligible_services')}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
                {eligibleServiceOptions(session).map((svc) => (
                  <label key={svc.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, cursor: svc.status === 'active' ? 'pointer' : 'default' }}>
                    <input
                      type="checkbox"
                      id={`session-eligible-${svc.id}`}
                      checked={draftEligibleIds.has(svc.id)}
                      disabled={savingDetails || svc.status !== 'active'}
                      onChange={(e) => {
                        const next = new Set(draftEligibleIds);
                        if (e.target.checked) next.add(svc.id); else next.delete(svc.id);
                        setDraftEligibleIds(next);
                      }}
                      style={{ width: 15, height: 15 }}
                    />
                    {svcLabel(svc)}
                  </label>
                ))}
              </div>
              <p style={formHelpTextStyle}>{t('eligible_services_hint')}</p>
            </div>
          </div>
        )}
      </CalendarEventInfoCard>

      {/* #4576: the participants section both calendar panels share. */}
      <EventParticipantsSection
        event={session}
        standalone={false}
        bookings={participants}
        serviceOffer={serviceOffer}
        isCancelled={isCancelled}
        canWrite={canWrite}
        onMutated={() => { onMutated(); void load(); }}
      />

      {/* #1391 — a role that cannot edit the Calendar (a Nutritionist) can
          still be allowed to send; it gets just that action. */}
      {!canWrite && canSendCommunication && (
        <div>
          <div style={sectionLabel}>Actions</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>{communicationControl}</div>
        </div>
      )}

      {/* Actions */}
      {canWrite && (
        <div>
          <div style={sectionLabel}>Actions</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {/* #979 §1 — a cancelled event offers exactly one action, and the
                three below are not among them: completing it, moving it or
                cancelling it again all act on a slot nobody is holding. */}
            {isCancelled ? (
              !showReactivateConfirm ? (
                <button
                  onClick={() => { setShowReactivateConfirm(true); setReactivateError(null); }}
                  style={{ ...btnBase, ...primaryActionColors, textAlign: 'left' }}
                >
                  {t('reactivate')}
                </button>
              ) : (
                /* §2 — the confirmation, as this panel's own inline confirm
                   card: the shape `Mark as completed` and `Cancel event`
                   already use, so a cancelled event's panel does not grow a
                   second overlay style of its own. */
                <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{t('reactivate_confirm_title')}</div>
                  <div style={{ fontSize: 12, color: '#6b7280' }}>{t('reactivate_confirm_message')}</div>
                  {reactivateError && (
                    <div style={{ fontSize: 12, color: '#dc2626', fontWeight: 600 }}>{reactivateError}</div>
                  )}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      onClick={handleReactivate}
                      disabled={reactivating}
                      style={{ ...btnBase, ...primaryActionColors, flex: 1, opacity: reactivating ? 0.6 : 1 }}
                    >
                      {reactivating ? t('reactivating') : t('reactivate')}
                    </button>
                    <button
                      onClick={() => { setShowReactivateConfirm(false); setReactivateError(null); }}
                      disabled={reactivating}
                      style={{ ...btnBase, ...secondaryActionColors }}
                    >
                      {t('cancel')}
                    </button>
                  </div>
                </div>
              )
            ) : (
            <>
            {/* #980 §8 — the one entry point into Edit mode, beside the
                panel's other actions. Absent while the form is open, so the
                panel is never offering to open a form it is already showing
                (#797), and absent on a cancelled event, whose trainer and
                space nobody is holding (#979 §1). */}
            {!editingDetails && (
              <button
                onClick={openEditDetails}
                style={{ ...btnBase, ...secondaryActionColors, textAlign: 'left' }}
              >
                {t('edit_details')}
              </button>
            )}

            {/* Change time */}
            {!showChangeTime ? (
              <button
                onClick={openChangeTime}
                style={{ ...btnBase, ...secondaryActionColors, textAlign: 'left' }}
              >
                Change time
              </button>
            ) : (
              <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>Change event time</div>
                <div>
                  <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 4 }}>Start</div>
                  <input
                    type="datetime-local"
                    value={newStartsAt}
                    onChange={(e) => setNewStartsAt(e.target.value)}
                    style={{ width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: 4, border: '1px solid #d1d5db', fontSize: 13 }}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 4 }}>End</div>
                  <input
                    type="datetime-local"
                    value={newEndsAt}
                    onChange={(e) => setNewEndsAt(e.target.value)}
                    style={{ width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: 4, border: '1px solid #d1d5db', fontSize: 13 }}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    onClick={handleSaveTime}
                    disabled={savingTime}
                    style={{ ...btnBase, ...primaryActionColors, flex: 1, opacity: savingTime ? 0.6 : 1 }}
                  >
                    {savingTime ? 'Saving…' : 'Save'}
                  </button>
                  <button
                    onClick={() => setShowChangeTime(false)}
                    style={{ ...btnBase, ...secondaryActionColors }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {communicationControl}

            {/* Cancel event */}
            {!showCancelConfirm ? (
              <button
                onClick={() => setShowCancelConfirm(true)}
                style={{ ...btnBase, ...destructiveSoftActionColors, textAlign: 'left' }}
              >
                {hasEnded ? 'Mark as cancelled' : 'Cancel event'}
              </button>
            ) : (
              <div style={{ ...cardStyle, border: '1px solid #fecaca', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#dc2626' }}>
                  {hasEnded ? 'Mark this event as cancelled?' : 'Cancel this event?'}
                </div>
                <div style={{ fontSize: 12, color: '#6b7280' }}>
                  {hasEnded
                    ? 'This event has already ended. Its status will change to Cancelled; members will not be notified.'
                    : 'This will cancel this event only. Future events in the series will not be affected.'}
                </div>
                {!hasEnded && <div style={{ fontSize: 12, color: '#6b7280' }}>{t('cancel_reason_note')}</div>}
                {!hasEnded && <textarea
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Reason for cancellation…"
                  rows={2}
                  style={{
                    width: '100%', boxSizing: 'border-box', padding: '6px 8px',
                    borderRadius: 4, border: '1px solid #d1d5db', fontSize: 13, resize: 'vertical',
                  }}
                />}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    onClick={handleCancel}
                    disabled={(!hasEnded && !cancelReason.trim()) || cancelling}
                    style={{ ...btnBase, ...destructiveActionColors, flex: 1, opacity: ((!hasEnded && !cancelReason.trim()) || cancelling) ? 0.6 : 1 }}
                  >
                    {cancelling ? 'Cancelling…' : hasEnded ? 'Mark as cancelled' : 'Cancel event'}
                  </button>
                  <button
                    onClick={() => { setShowCancelConfirm(false); setCancelReason(''); }}
                    style={{ ...btnBase, ...secondaryActionColors }}
                  >
                    Keep event
                  </button>
                </div>
              </div>
            )}

            {/* #977 §4/§11 — Mark as completed. Offered only once the event
                has ended and only while it is awaiting confirmation: a future
                event needs no action from the teacher (§2), and an empty slot
                that passed is already `Not used` without one (§3). */}
            {canMarkCompleted && (
              !showCompleteConfirm ? (
                <>
                  {/* #1382 §4 — one step. With every attendee confirmed this
                      completes at once; only unconfirmed attendance asks, and
                      that question is the warning below, not a second prompt. */}
                  <button
                    onClick={() => {
                      setCompleteError(null);
                      if (unconfirmedCount > 0) setShowCompleteConfirm(true);
                      else void handleMarkCompleted();
                    }}
                    disabled={completing}
                    style={{ ...btnBase, ...primaryActionColors, textAlign: 'left', opacity: completing ? 0.6 : 1 }}
                  >
                    {completing ? t('marking_completed') : t('mark_completed')}
                  </button>
                  {completeError && (
                    <div style={{ fontSize: 12, color: '#dc2626', fontWeight: 600 }}>{completeError}</div>
                  )}
                </>
              ) : (
                <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{t('complete_unconfirmed_title')}</div>
                  <div style={{ fontSize: 12, color: '#6b7280' }}>{t('complete_unconfirmed_message')}</div>
                  {completeError && (
                    <div style={{ fontSize: 12, color: '#dc2626', fontWeight: 600 }}>{completeError}</div>
                  )}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      onClick={handleMarkCompleted}
                      disabled={completing}
                      style={{ ...btnBase, ...primaryActionColors, flex: 1, opacity: completing ? 0.6 : 1 }}
                    >
                      {completing ? t('marking_completed') : t('complete_event')}
                    </button>
                    <button
                      onClick={() => { setShowCompleteConfirm(false); setCompleteError(null); }}
                      disabled={completing}
                      style={{ ...btnBase, ...secondaryActionColors }}
                    >
                      {t('cancel')}
                    </button>
                  </div>
                </div>
              )
            )}

            </>
            )}
          </div>
        </div>
      )}

    </div>
  );
}

