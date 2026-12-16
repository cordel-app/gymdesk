/**
 * #4544: how the custom event panel's fields depend on each other when staff
 * configure a standalone Calendar Event (one with no Activity). Pure, so the
 * panel only wires it: every upstream change goes through one of these and the
 * dependent values it invalidates are cleared here, never left to the API to
 * refuse.
 *
 * The API stays the judge of what is stored (`validateStandaloneRefs()` in
 * `api/src/api/calendar-events.ts`); this keeps the form from offering a
 * combination it would refuse.
 */
import type { CalendarEventForm, EventType } from './CalendarEventModal';

interface SpaceRef { id: number; center_id?: number | null }
interface TrainerRef { gym_membership_id: number }

/** A standalone event: no Activity chosen. */
export function isStandalone(form: Pick<CalendarEventForm, 'activity_type_id'>): boolean {
  return !form.activity_type_id;
}

/**
 * The Activity select went back to `—`: nothing the Activity filled in is kept,
 * so the event starts again from blank values (#4544 §3). The times stay —
 * they are where the staff member clicked on the grid, not the Activity's.
 */
export function clearActivityDefaults(form: CalendarEventForm): CalendarEventForm {
  return {
    ...form, activity_type_id: '', color: '', location_type: 'physical',
    center_id: '', space_id: '', trainer_membership_id: '',
  };
}

/** Center changed: a Space that belongs to another Center is cleared (#2559). */
export function withCenter(form: CalendarEventForm, centerId: string, spaces: SpaceRef[]): CalendarEventForm {
  const sp = spaces.find((x) => String(x.id) === form.space_id);
  const keep = !centerId || !sp || sp.center_id == null || String(sp.center_id) === centerId;
  return { ...form, center_id: centerId, space_id: keep ? form.space_id : '' };
}

/** Space chosen with no Center yet: the event takes the Space's Center. */
export function withSpace(form: CalendarEventForm, spaceId: string, spaces: SpaceRef[]): CalendarEventForm {
  const sp = spaces.find((x) => String(x.id) === spaceId);
  const centerId = !form.center_id && sp?.center_id != null ? String(sp.center_id) : form.center_id;
  return { ...form, space_id: spaceId, center_id: centerId };
}

/**
 * The Center's trainers arrived (`GET /trainers?center_id=`): a trainer the
 * staff member picked who is not linked to the newly chosen Center is cleared.
 */
export function withCenterTrainers(form: CalendarEventForm, centerTrainers: TrainerRef[]): CalendarEventForm {
  if (!form.trainer_membership_id) return form;
  const linked = centerTrainers.some((tr) => String(tr.gym_membership_id) === form.trainer_membership_id);
  return linked ? form : { ...form, trainer_membership_id: '' };
}

/** Event type changed: the other type's capacity or service list is dropped. */
export function withEventType(form: CalendarEventForm, type: EventType): CalendarEventForm {
  return type === 'professional_services'
    ? { ...form, event_type: type, capacity: '' }
    : { ...form, event_type: type, eligible_professional_service_ids: [] };
}

/**
 * What stops a save before it is sent, as a `calendar` message key, or null.
 * A standalone event must be given a type — it has no Activity to take one
 * from — and a Professional Services Based one at least one service.
 */
export function standaloneFormError(form: CalendarEventForm): string | null {
  if (!isStandalone(form)) return null;
  if (!form.event_type) return 'error_event_type_required';
  if (form.event_type === 'professional_services' && form.eligible_professional_service_ids.length === 0) {
    return 'error_event_services_required';
  }
  return null;
}
