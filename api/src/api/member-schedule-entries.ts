import { Router } from 'express';
import { localizeCatalogueNames } from './catalogue-names';
import { db } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { SlotIdentity, slotIdentityKey } from '../domain/personalTrainingSlots';
import {
  ScheduleEntryRow,
  belowFamilyMinimum,
  groupScheduleEntries,
  parseEntryMemberIds,
  parseEntrySlots,
  parseOneSlot,
} from '../domain/scheduleEntries';
import { participantRequirementMet, searchRuleSlots } from '../domain/scheduleRuleSearch';
import { ownerFamilyMemberIds } from './owner-family';
import { familyWalletOf } from './family-wallet';
import { loadServiceBalanceViews } from './service-reservation';
import { bookingHorizonEndDate } from '../domain/prebooking';
import {
  MemberBalanceNeed,
  balanceShortfalls,
  balanceWarningAccepted,
  horizonBookingCount,
} from '../domain/scheduleBalanceWarning';
import {
  bookSelectedSlots,
  describeSlotRun,
  loadProjection,
  loadSelections,
  noBalanceRefusal,
  replaceSelections,
} from './member-personal-training-slots';

/**
 * #3090 stage 5 — create, read, update and delete Professional Services
 * Schedule entries.
 *
 *   GET    /members/:memberId/personal-training-slots/entries   the family's entries
 *   POST   …/entries   { slot | slots, member_ids?, confirm_balance_shortfall? }  add the slot(s) to each member's pattern and book them
 *   PUT    …/entries   { previous_slot, slot, member_ids? }    move an entry to another slot and/or other members
 *   DELETE …/entries   { slot }                                remove the slot from every family member holding it
 *   POST   …/entries/search { professional_service_id, member_ids }  #3895 stage 3: the slots the members could take together (read only)
 *
 * An entry is a slot identity plus the family members whose
 * `member_recurring_slots` hold it (`domain/scheduleEntries.ts`). Nothing new is
 * stored or decided: the pattern is written through `replaceSelections()`, every
 * date is booked through `bookSelectedSlots()` → `bookMemberOnSession()`, and
 * the nightly rolling window (`POST /recurring-bookings/run`) keeps booking from
 * the same rows. Editing or deleting an entry changes future generation only:
 * bookings already made are kept, as unticking a slot in the grid always did
 * (#647 §5), and are cancelled through the normal booking actions.
 *
 * Every write is validated for every member before anything is written (family
 * membership, the `family_only` minimum, the slot being offered to that member),
 * so a refused request changes nothing.
 *
 * #3895 stage 4: POST and PUT then compare each member's bookings inside the
 * rolling booking horizon with the available balance of the slot's service
 * (`domain/scheduleBalanceWarning.ts`). A shortfall answers
 * `409 balance_shortfall` naming the members and writes nothing, until the
 * request is resent with `confirm_balance_shortfall: true`; the confirmed save is
 * the ordinary one — it grants no unit and bypasses no booking rule.
 */
export const memberScheduleEntriesRouter = Router({ mergeParams: true });

// #4392: a Professional Service is named in the viewer's profile language (#4386's rule); only the
// service's own name fields, so an Activity, a Center or a Member sharing its name is untouched.
memberScheduleEntriesRouter.use(localizeCatalogueNames({
  kinds: ['service'], fields: ['name', 'professional_service_name'], alsoStatuses: [409],
}));

function parseMemberId(req: { params: unknown }): number | null {
  const memberId = parseInt((req.params as { memberId: string }).memberId, 10);
  return Number.isInteger(memberId) && memberId > 0 ? memberId : null;
}

async function findMember(gymId: string, memberId: number): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [memberId, gymId],
  );
  return rows.length > 0;
}

/** The family's stored weekly slots, with the names the list shows. */
async function loadEntries(gymId: string, familyIds: number[]) {
  const marks = familyIds.map(() => '?').join(',');
  const { rows } = await db.query<ScheduleEntryRow & { start_time: string; end_time: string }>(
    `SELECT mrs.id AS selection_id, mrs.member_id, m.name AS member_name,
            mrs.iso_weekday AS weekday, mrs.start_time, mrs.end_time,
            mrs.activity_type_id, at.name AS activity_type_name,
            mrs.professional_service_id, ps.name AS professional_service_name,
            mrs.center_id, c.name AS center_name
       FROM member_recurring_slots mrs
       JOIN members m ON m.id = mrs.member_id AND m.deleted_at IS NULL
       JOIN activity_types at ON at.id = mrs.activity_type_id
       JOIN professional_services ps ON ps.id = mrs.professional_service_id
       LEFT JOIN centers c ON c.id = mrs.center_id
      WHERE mrs.gym_id = ? AND mrs.member_id IN (${marks})`,
    [gymId, ...familyIds],
  );
  return groupScheduleEntries(rows.map((r) => ({
    ...r,
    selection_id: Number(r.selection_id),
    member_id: Number(r.member_id),
    weekday: Number(r.weekday),
    start_time: String(r.start_time).slice(0, 5),
    end_time: String(r.end_time).slice(0, 5),
    activity_type_id: Number(r.activity_type_id),
    professional_service_id: Number(r.professional_service_id),
    center_id: r.center_id == null ? null : Number(r.center_id),
  })));
}

type Refusal = { status: number; body: Record<string, unknown> };

/**
 * Judges the members of an entry for `slot`: all of the card member's family,
 * enough for a `family_only` service, and the slot offered to each of them.
 */
async function judgeMembers(
  gymId: string, familyIds: number[], memberIds: number[], slot: SlotIdentity,
): Promise<Refusal | null> {
  const family = new Set(familyIds);
  const outsider = memberIds.find((id) => !family.has(id));
  if (outsider !== undefined) {
    return { status: 400, body: { error: 'Member is not part of this family', code: 'member_not_in_family', member_id: outsider } };
  }

  const { rows } = await db.query<{ booking_type: string | null; min_participants: number | null }>(
    `SELECT ps.booking_type, ps.min_participants FROM professional_services ps
      WHERE ps.id = ? AND (ps.gym_id IS NULL OR ps.gym_id = ?)`,
    [slot.professional_service_id, gymId],
  );
  const min = belowFamilyMinimum(rows[0] ?? null, memberIds.length);
  if (min !== null) {
    return {
      status: 400,
      body: { error: 'This service needs more participants from the family', code: 'participants_below_minimum', min_participants: min },
    };
  }

  const key = slotIdentityKey(slot);
  for (const id of memberIds) {
    const { days } = await loadProjection(gymId, id, await loadSelections(gymId, id));
    const offered = days.some((d) => d.slots.some((s) => slotIdentityKey(s) === key));
    if (!offered) {
      return {
        status: 400,
        body: { error: 'This slot is not available for the member in the current window', code: 'slot_not_available', member_id: id, slot },
      };
    }
  }
  return null;
}

/**
 * #3895 stage 4: the save-time balance warning, evaluated against the live
 * balance — `available` already excludes the units earlier rules' bookings
 * reserved. `null` when every member is covered.
 */
async function balanceShortfallRefusal(
  gymId: string, memberIds: number[], slots: SlotIdentity[],
): Promise<Refusal | null> {
  const serviceIds = [...new Set(slots.map((s) => Number(s.professional_service_id)))];
  const members = new Map<number, { days: Awaited<ReturnType<typeof loadProjection>>['days']; horizonEnd: string; wallet: string; balances: Map<number, { available: number }> }>();
  for (const id of memberIds) {
    const projection = await loadProjection(gymId, id, await loadSelections(gymId, id));
    const wallet = await familyWalletOf(db, gymId, id);
    members.set(id, {
      days: projection.days,
      horizonEnd: bookingHorizonEndDate(projection.timezone),
      wallet: wallet.familyId != null ? `f${wallet.familyId}` : `m${id}`,
      balances: await loadServiceBalanceViews(gymId, id),
    });
  }

  const shortfalls: Array<Record<string, unknown>> = [];
  for (const serviceId of serviceIds) {
    const serviceSlots = slots.filter((s) => Number(s.professional_service_id) === serviceId);
    const needs: MemberBalanceNeed[] = memberIds.map((id) => {
      const m = members.get(id)!;
      return {
        member_id: id,
        wallet_key: m.wallet,
        needed: horizonBookingCount(m.days, serviceSlots, m.horizonEnd),
        available: m.balances.get(serviceId)?.available ?? 0,
      };
    });
    for (const s of balanceShortfalls(needs)) shortfalls.push({ ...s, professional_service_id: serviceId });
  }
  if (shortfalls.length === 0) return null;

  const { rows: names } = await db.query<{ id: number; name: string }>(
    `SELECT id, name FROM members WHERE gym_id = ? AND id IN (${memberIds.map(() => '?').join(',')})`,
    [gymId, ...memberIds],
  );
  const { rows: services } = await db.query<{ id: number; name: string }>(
    `SELECT id, name FROM professional_services
      WHERE (gym_id IS NULL OR gym_id = ?) AND id IN (${serviceIds.map(() => '?').join(',')})`,
    [gymId, ...serviceIds],
  );
  const memberName = new Map(names.map((r) => [Number(r.id), r.name]));
  const serviceName = new Map(services.map((r) => [Number(r.id), r.name]));
  return {
    status: 409,
    body: {
      error: 'Some members do not have enough balance for the bookings of the next seven days',
      code: 'balance_shortfall',
      shortfalls: shortfalls.map((s) => ({
        ...s,
        member_name: memberName.get(Number(s.member_id)) ?? null,
        professional_service_name: serviceName.get(Number(s.professional_service_id)) ?? null,
      })),
    },
  };
}

/** Removes `slot` from each member's stored pattern; bookings are not touched. */
async function removeSlot(gymId: string, memberIds: number[], slot: SlotIdentity, actor: string | null) {
  const key = slotIdentityKey(slot);
  for (const id of memberIds) {
    const current = await loadSelections(gymId, id);
    const wanted = current.filter((s) => slotIdentityKey(s) !== key);
    if (wanted.length !== current.length) await replaceSelections(gymId, id, wanted, current, actor);
  }
}

/**
 * Adds `slots` to each member's stored pattern and books the window for them —
 * #3090 stage 9: all the slots in one run, so the member's balance is spent on
 * the earliest classes across every slot and the later ones are Pre-booked
 * where the booking path allows it (#3648).
 */
async function addAndBook(gymId: string, memberIds: number[], slots: SlotIdentity[], actor: string | null) {
  const members: Array<Record<string, unknown>> = [];
  let created = 0;
  let prebooked = 0;
  let skipped = 0;
  let failed = 0;
  for (const id of memberIds) {
    const current = await loadSelections(gymId, id);
    const held = new Set(current.map((s) => slotIdentityKey(s)));
    const added = slots.filter((s) => !held.has(slotIdentityKey(s)));
    if (added.length > 0) {
      await replaceSelections(gymId, id, [...current, ...added], current, actor);
    }
    const projection = await loadProjection(gymId, id, await loadSelections(gymId, id));
    const run = await bookSelectedSlots(gymId, id, slots, projection.days, actor, true);
    created += run.created;
    prebooked += run.prebooked;
    skipped += run.skipped;
    failed += run.failed;
    members.push({
      member_id: id, created: run.created, prebooked: run.prebooked, skipped: run.skipped, failed: run.failed,
      slots: describeSlotRun(run.slots),
    });
  }
  return { created, prebooked, skipped, failed, members };
}

memberScheduleEntriesRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = parseMemberId(req);
  if (memberId === null) return res.status(400).json({ error: 'memberId must be a positive integer' });
  try {
    if (!(await findMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    const familyIds = await ownerFamilyMemberIds(db, gymId, memberId);
    res.json({ entries: await loadEntries(gymId, familyIds) });
  } catch (err) { next(err); }
});

/**
 * #3895 stage 3: the Search of `+ Add Schedule Rule`. Read only — nothing is
 * stored or booked. The members must be of the card member's family and satisfy
 * the service's participant requirement (`participantRequirementMet()`, the rule
 * the Admin's Search button mirrors); each is projected through
 * `loadProjection()` (their own balances and eligibility) and
 * `searchRuleSlots()` keeps the slots free for the whole group on more than half
 * of their dates.
 */
memberScheduleEntriesRouter.post('/search', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = parseMemberId(req);
  if (memberId === null) return res.status(400).json({ error: 'memberId must be a positive integer' });
  const body = (req.body ?? {}) as { professional_service_id?: unknown; member_ids?: unknown };
  const serviceId = Number(body.professional_service_id);
  if (!Number.isInteger(serviceId) || serviceId <= 0) {
    return res.status(400).json({ error: 'professional_service_id must be a positive integer' });
  }
  const ids = parseEntryMemberIds(body.member_ids, memberId);
  if ('error' in ids) return res.status(400).json({ error: ids.error });

  try {
    if (!(await findMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    const { rows } = await db.query<{ booking_type: string | null; min_participants: number | null }>(
      `SELECT booking_type, min_participants FROM professional_services
        WHERE id = ? AND (gym_id IS NULL OR gym_id = ?) AND deleted_at IS NULL`,
      [serviceId, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Professional Service not found' });
    const familyIds = new Set(await ownerFamilyMemberIds(db, gymId, memberId));
    const outsider = ids.ids.find((id) => !familyIds.has(id));
    if (outsider !== undefined) {
      return res.status(400).json({ error: 'Member is not part of this family', code: 'member_not_in_family', member_id: outsider });
    }
    if (!participantRequirementMet(rows[0], ids.ids.length)) {
      return res.status(400).json({
        error: 'This service needs more participants from the family',
        code: 'participants_below_minimum',
        min_participants: Math.max(1, Number(rows[0].min_participants ?? 1)),
      });
    }

    const projections = [];
    for (const id of ids.ids) projections.push(await loadProjection(gymId, id, await loadSelections(gymId, id)));
    const result = searchRuleSlots(projections.map((p) => p.days), serviceId);
    res.json({ window: projections[0].window, ...result });
  } catch (err) { next(err); }
});

memberScheduleEntriesRouter.post('/', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = parseMemberId(req);
  if (memberId === null) return res.status(400).json({ error: 'memberId must be a positive integer' });
  const body = (req.body ?? {}) as { slot?: unknown; slots?: unknown; member_ids?: unknown; confirm_balance_shortfall?: unknown };
  // #3090 stage 9: several weekly slots in one request (`slots`), or one (`slot`).
  const parsed = parseEntrySlots(body.slot, body.slots);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const ids = parseEntryMemberIds(body.member_ids, memberId);
  if ('error' in ids) return res.status(400).json({ error: ids.error });

  try {
    if (!(await findMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    const familyIds = await ownerFamilyMemberIds(db, gymId, memberId);
    // Every slot is judged for every member before anything is written.
    for (const slot of parsed.slots) {
      const refusal = await judgeMembers(gymId, familyIds, ids.ids, slot);
      if (refusal) return res.status(refusal.status).json(refusal.body);
    }
    // #4137: a member with no available balance on a slot's service cannot start the
    // booking; the shortfall warning below (confirmable) is only for a partial balance.
    for (const id of ids.ids) {
      const none = await noBalanceRefusal(gymId, id, parsed.slots);
      if (none) return res.status(409).json(none);
    }
    if (!balanceWarningAccepted(body.confirm_balance_shortfall)) {
      const warning = await balanceShortfallRefusal(gymId, ids.ids, parsed.slots);
      if (warning) return res.status(warning.status).json(warning.body);
    }

    const run = await addAndBook(gymId, ids.ids, parsed.slots, resolveRequestActor(getTenantContext(req)));
    recordAudit(req, {
      action: 'create_schedule_entry',
      entityType: 'member',
      entityId: String(memberId),
      next: {
        ...(parsed.slots.length === 1
          ? { slot: slotIdentityKey(parsed.slots[0]) }
          : { slots: parsed.slots.map((sl) => slotIdentityKey(sl)) }),
        member_ids: ids.ids, created: run.created, prebooked: run.prebooked,
      },
    });
    res.status(201).json({ ...run, entries: await loadEntries(gymId, familyIds) });
  } catch (err) { next(err); }
});

memberScheduleEntriesRouter.put('/', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = parseMemberId(req);
  if (memberId === null) return res.status(400).json({ error: 'memberId must be a positive integer' });
  const body = (req.body ?? {}) as { previous_slot?: unknown; slot?: unknown; member_ids?: unknown; confirm_balance_shortfall?: unknown };
  const previous = parseOneSlot(body.previous_slot, 'previous_slot');
  if ('error' in previous) return res.status(400).json({ error: previous.error });
  const slot = parseOneSlot(body.slot, 'slot');
  if ('error' in slot) return res.status(400).json({ error: slot.error });
  const ids = parseEntryMemberIds(body.member_ids, memberId);
  if ('error' in ids) return res.status(400).json({ error: ids.error });

  try {
    if (!(await findMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    const familyIds = await ownerFamilyMemberIds(db, gymId, memberId);
    const before = await loadEntries(gymId, familyIds);
    const prevKey = slotIdentityKey(previous.slot);
    const entry = before.find((e) => slotIdentityKey(e) === prevKey);
    if (!entry) return res.status(404).json({ error: 'Schedule entry not found', code: 'entry_not_found' });

    const refusal = await judgeMembers(gymId, familyIds, ids.ids, slot.slot);
    if (refusal) return res.status(refusal.status).json(refusal.body);
    for (const id of ids.ids) {
      const none = await noBalanceRefusal(gymId, id, [slot.slot]);
      if (none) return res.status(409).json(none);
    }
    if (!balanceWarningAccepted(body.confirm_balance_shortfall)) {
      const warning = await balanceShortfallRefusal(gymId, ids.ids, [slot.slot]);
      if (warning) return res.status(warning.status).json(warning.body);
    }

    const actor = resolveRequestActor(getTenantContext(req));
    const sameSlot = prevKey === slotIdentityKey(slot.slot);
    // The previous slot leaves every member who held it, except — when the slot
    // is unchanged — those who stay on the entry (their row and created_at are kept).
    const leaving = entry.members
      .map((m) => m.member_id)
      .filter((id) => !(sameSlot && ids.ids.includes(id)));
    await removeSlot(gymId, leaving, previous.slot, actor);
    const run = await addAndBook(gymId, ids.ids, [slot.slot], actor);

    recordAudit(req, {
      action: 'update_schedule_entry',
      entityType: 'member',
      entityId: String(memberId),
      previous: { slot: prevKey, member_ids: entry.members.map((m) => m.member_id) },
      next: { slot: slotIdentityKey(slot.slot), member_ids: ids.ids, created: run.created },
    });
    res.json({ ...run, entries: await loadEntries(gymId, familyIds) });
  } catch (err) { next(err); }
});

memberScheduleEntriesRouter.delete('/', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = parseMemberId(req);
  if (memberId === null) return res.status(400).json({ error: 'memberId must be a positive integer' });
  const slot = parseOneSlot(((req.body ?? {}) as { slot?: unknown }).slot, 'slot');
  if ('error' in slot) return res.status(400).json({ error: slot.error });

  try {
    if (!(await findMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    const familyIds = await ownerFamilyMemberIds(db, gymId, memberId);
    const key = slotIdentityKey(slot.slot);
    const entry = (await loadEntries(gymId, familyIds)).find((e) => slotIdentityKey(e) === key);
    if (!entry) return res.status(404).json({ error: 'Schedule entry not found', code: 'entry_not_found' });

    const memberIds = entry.members.map((m) => m.member_id);
    await removeSlot(gymId, memberIds, slot.slot, resolveRequestActor(getTenantContext(req)));
    recordAudit(req, {
      action: 'delete_schedule_entry',
      entityType: 'member',
      entityId: String(memberId),
      previous: { slot: key, member_ids: memberIds },
    });
    res.json({ entries: await loadEntries(gymId, familyIds) });
  } catch (err) { next(err); }
});
