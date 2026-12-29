import { Router, Request, Response } from 'express';
import { db, type Tx } from '../infra/db';
import { documentMatchSql, readPerson } from '../infra/personal-data';
import { JobReport, finishJobRun, safeErrorSummary, startJobRun } from '../infra/job-run-log';
import { deleteStorageObject, storageKeyFromObjectUrl } from '../infra/storage';
import { AUDITED_TABLES, SYSTEM_ACTOR } from '../domain/auditActor';
import { NON_OBLIGATION_EVENT_TYPES } from '../domain/billingEventStatus';
import { jobRunOptionsFromHeaders } from '../domain/jobDiagnostics';
import { buildOutcomeMetrics } from '../domain/jobRuns';
import { latestEnrollmentStatusSql } from '../domain/memberEnrollment';
import { isGymOwnedMemberImageUrl } from '../domain/memberImages';
import { isOwnedStaffImageUrl } from '../domain/staffImages';
import { notZeroAmountFailureSql } from '../domain/unresolvedPayment';
import {
  ANONYMIZED, HEALTH_AUDIT_ENTITIES, MEMBER_RECORD_TABLES, PERSON_COLUMNS, PERSON_TABLES,
  anonymizedColumns, redactAuditRow, retentionConfig, retentionSkip,
  type AuditPerson, type AuditRow, type PersonKind, type RetentionConfig, type RetentionSkip,
} from '../domain/personalDataRetention';

/**
 * #4783: removes the personal data of deleted Members and Staff in two steps
 * (`domain/personalDataRetention.ts` says what and when).
 *
 * The shape of every other system job: system-wide, mounted outside `tenantContext` behind the
 * internal-run limiter, authenticated by `INTERNAL_JOBS_SECRET`, fired by its own workflow
 * (`.github/workflows/personal-data-retention.yml`) through the admin relay, startable from
 * Cordel → Jobs, with its history in `job_run_log`. It is off until
 * `PERSONAL_DATA_RETENTION_ENABLED=true`: until then a scheduled or Debug run removes nothing
 * and only a Sandbox evaluates the records.
 *
 * Each person is handled on their own and every statement can run again, so a failure leaves
 * the record due for the next run and never stops the others. `erasePerson()` is also what the
 * Recycle Bin calls when the Gym Manager runs the first step early.
 */
export const personalDataRetentionRouter = Router();

/** How many people one run changes at most; the next run continues. */
export const PERSONAL_DATA_MAX_PER_RUN = 500;
const PAGE_SIZE = 200;
const NON_OBLIGATION_SQL = NON_OBLIGATION_EVENT_TYPES.map((t) => `'${t}'`).join(', ');

export type EraseResult = 'erased' | 'not_found' | 'already_erased' | RetentionSkip;

interface DeletedPerson {
  id: number;
  gym_id: string;
  name: string;
  image_url: string | null;
  image_thumbnail_url: string | null;
  personal_data_erased_at: Date | null;
}

const nameSql = (kind: PersonKind) => (kind === 'member' ? 'p.name' : `TRIM(CONCAT(p.first_name, ' ', p.last_name))`);

/** Why a deleted Member is left alone: a plan in force, or money still owed or in flight. */
async function skipReason(q: Pick<Tx, 'query'>, kind: PersonKind, id: number, gymId: string): Promise<RetentionSkip | null> {
  if (kind === 'staff') return null;
  const { rows } = await q.query<{ plan_status: string | null; debt: number }>(
    `SELECT ${latestEnrollmentStatusSql('m')} AS plan_status,
            EXISTS (SELECT 1 FROM billing_events be
                     WHERE be.gym_id = m.gym_id AND (be.member_id = m.id OR be.payer_member_id = m.id)
                       AND be.status IN ('failed', 'overdue', 'pending')
                       AND be.event_type NOT IN (${NON_OBLIGATION_SQL})
                       AND ${notZeroAmountFailureSql('be')}) AS debt
       FROM members m WHERE m.id = ? AND m.gym_id = ?`,
    [id, gymId],
  );
  return retentionSkip(rows[0]?.plan_status ?? null, Number(rows[0]?.debt ?? 0) === 1);
}

async function lockDeleted(tx: Tx, kind: PersonKind, id: number, gymId: string): Promise<DeletedPerson | null> {
  const { rows } = await tx.query<DeletedPerson>(
    `SELECT p.id, p.gym_id, ${nameSql(kind)} AS name, p.image_url, p.image_thumbnail_url, p.personal_data_erased_at
       FROM ${PERSON_TABLES[kind]} p
      WHERE p.id = ? AND p.gym_id = ? AND p.deleted_at IS NOT NULL FOR UPDATE`,
    [id, gymId],
  );
  return rows[0] ?? null;
}

/** Deletes the person's own photo objects. A failure throws: the photo is personal data, not an orphan to sweep later. */
async function deletePhotos(kind: PersonKind, person: DeletedPerson): Promise<void> {
  const { rows } = await db.query<{ prefix: string | null }>(
    'SELECT storage_folder_prefix AS prefix FROM gyms WHERE id = ?', [person.gym_id]);
  const owned = kind === 'member' ? isGymOwnedMemberImageUrl : isOwnedStaffImageUrl;
  for (const url of new Set([person.image_url, person.image_thumbnail_url])) {
    if (!owned(url, rows[0]?.prefix)) continue;
    const key = storageKeyFromObjectUrl(url as string);
    if (key) await deleteStorageObject(key);
  }
}

/** The first step for one deleted person. `actor` is `null` for the job. */
export async function erasePerson(
  kind: PersonKind, id: number, gymId: string,
  actor: { userId: string | null; name: string | null; source: string } | null,
): Promise<EraseResult> {
  return db.transaction(async (tx) => {
    const person = await lockDeleted(tx, kind, id, gymId);
    if (!person) return 'not_found';
    if (person.personal_data_erased_at) return 'already_erased';
    const skip = await skipReason(tx, kind, id, gymId);
    if (skip) return skip;

    await deletePhotos(kind, person);

    // The ids of the deleted health records, so the second step finds their audit entries.
    const removed: Record<string, number[]> = {};
    if (kind === 'member') {
      for (const [entity, table] of Object.entries(HEALTH_AUDIT_ENTITIES)) {
        const { rows } = await tx.query<{ id: number }>(`SELECT id FROM ${table} WHERE member_id = ? AND gym_id = ?`, [id, gymId]);
        removed[entity] = rows.map((r) => Number(r.id));
      }
      for (const table of MEMBER_RECORD_TABLES) {
        await tx.query(`DELETE FROM ${table} WHERE member_id = ? AND gym_id = ?`, [id, gymId]);
      }
    }
    await tx.query(
      `UPDATE ${PERSON_TABLES[kind]}
          SET ${PERSON_COLUMNS[kind].erase.map((c) => `${c} = NULL`).join(', ')},
              personal_data_erased_at = UTC_TIMESTAMP(), modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ?`,
      [actor ? actor.name : SYSTEM_ACTOR, id, gymId],
    );
    await tx.query(
      `INSERT INTO audit_logs (gym_id, actor_user_id, actor_name, action, entity_type, entity_id, entity_name, new_values, source)
       VALUES (?, ?, ?, 'erase_personal_data', ?, ?, ?, ?, ?)`,
      [gymId, actor?.userId ?? null, actor ? actor.name : SYSTEM_ACTOR, kind, String(id), person.name,
        kind === 'member' ? JSON.stringify({ removed_records: removed }) : null, actor?.source ?? 'system'],
    );
    return 'erased';
  });
}

/** `JSON` columns arrive parsed or as text depending on the driver path. */
function parsed(value: unknown): any {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Everything the gym's records say about who the person was, read before it is removed. */
async function loadAuditPerson(kind: PersonKind, id: number, gymId: string): Promise<AuditPerson> {
  const { rows } = await db.query<Record<string, any>>(
    `SELECT p.*, ${nameSql(kind)} AS full_name FROM ${PERSON_TABLES[kind]} p WHERE p.id = ? AND p.gym_id = ?`, [id, gymId]);
  const p = readPerson(kind, rows[0]);
  const names = new Set<string>([p.full_name]);
  const contacts = new Set<string>([p.email, p.company_email, p.nif_nie_passport, p.national_id]);
  const healthEntities = new Set<string>();

  // Their own entries also hold the names and emails they had before.
  const { rows: own } = await db.query<AuditRow>(
    `SELECT entity_name, previous_values, new_values FROM audit_logs
      WHERE gym_id = ? AND entity_type = ? AND entity_id = ?`, [gymId, kind, String(id)]);
  for (const entry of own) {
    if (entry.entity_name) names.add(entry.entity_name);
    for (const v of [parsed(entry.previous_values), parsed(entry.new_values)]) {
      if (!v || typeof v !== 'object') continue;
      if (typeof v.name === 'string') names.add(v.name);
      if (typeof v.first_name === 'string' && typeof v.last_name === 'string') names.add(`${v.first_name} ${v.last_name}`.trim());
      if (typeof v.email === 'string') contacts.add(v.email);
      for (const [entity, ids] of Object.entries(v.removed_records ?? {})) {
        for (const recordId of ids as number[]) healthEntities.add(`${entity}:${recordId}`);
      }
    }
  }
  const clean = (set: Set<string>) => [...set].filter((s) => s && s.trim() !== '' && s !== ANONYMIZED);
  // A contact is looked for inside longer texts, so one of a few characters would match unrelated ones.
  const searchable = clean(contacts).filter((c) => c.length >= 6);
  const allNames = clean(names);

  // A name another person of the gym also has stays in the entries that do not point at this
  // person by id: it leaves when the last of them is anonymized.
  const uniqueNames: string[] = [];
  for (const name of allNames) {
    const { rows: other } = await db.query<{ n: number }>(
      `SELECT EXISTS (SELECT 1 FROM members WHERE gym_id = ? AND name = ? AND NOT (? = 'member' AND id = ?))
           OR EXISTS (SELECT 1 FROM staff WHERE gym_id = ? AND TRIM(CONCAT(first_name, ' ', last_name)) = ? AND NOT (? = 'staff' AND id = ?))
           OR EXISTS (SELECT 1 FROM gym_memberships WHERE gym_id = ? AND name = ?) AS n`,
      [gymId, name, kind, id, gymId, name, kind, id, gymId, name]);
    if (Number(other[0].n) === 0) uniqueNames.push(name);
  }
  // The same for a contact: an erased person may have registered again with their email.
  const uniqueContacts: string[] = [];
  for (const contact of searchable) {
    const member = documentMatchSql('member', 'm', gymId, contact);
    const staff = documentMatchSql('staff', 's', gymId, contact);
    const { rows: other } = await db.query<{ n: number }>(
      `SELECT EXISTS (SELECT 1 FROM members m WHERE m.gym_id = ? AND (m.email = ? OR ${member.sql}) AND NOT (? = 'member' AND m.id = ?))
           OR EXISTS (SELECT 1 FROM staff s WHERE s.gym_id = ? AND (? IN (s.email, s.company_email) OR ${staff.sql}) AND NOT (? = 'staff' AND s.id = ?)) AS n`,
      [gymId, contact, ...member.params, kind, id, gymId, contact, ...staff.params, kind, id]);
    if (Number(other[0].n) === 0) uniqueContacts.push(contact);
  }
  return { kind, id, names: allNames, uniqueNames, contacts: searchable, uniqueContacts, healthEntities };
}

/** Removes the person's values from the gym's audit entries; the entries stay. */
async function redactAuditLog(person: AuditPerson, gymId: string): Promise<void> {
  const where: string[] = ['(entity_type = ? AND entity_id = ?)'];
  const params: unknown[] = [person.kind, String(person.id)];
  for (const name of person.names) {
    where.push('entity_name = ?', 'entity_name LIKE ?', 'actor_name = ?', 'actor_name LIKE ?');
    params.push(name, `${escapeLike(name)} — %`, name, `%(impersonating ${escapeLike(name)})`);
  }
  for (const contact of person.contacts) {
    where.push('entity_name LIKE ?');
    params.push(`%${escapeLike(contact)}%`);
  }
  for (const column of ['previous_values', 'new_values']) {
    if (person.kind === 'member') {
      where.push(`JSON_UNQUOTE(JSON_EXTRACT(${column}, '$.member.id')) = ?`, `JSON_UNQUOTE(JSON_EXTRACT(${column}, '$.member_id')) = ?`);
      params.push(String(person.id), String(person.id));
    }
    for (const text of person.names) {
      where.push(`JSON_SEARCH(${column}, 'one', ?) IS NOT NULL`);
      params.push(`${escapeLike(text)}%`);
    }
    for (const text of person.contacts) {
      where.push(`JSON_SEARCH(${column}, 'one', ?) IS NOT NULL`);
      params.push(`%${escapeLike(text)}%`);
    }
  }
  for (const key of person.healthEntities) {
    const [type, entityId] = key.split(':');
    where.push('(entity_type = ? AND entity_id = ?)');
    params.push(type, entityId);
  }

  let lastId = 0;
  for (;;) {
    const { rows } = await db.query<AuditRow>(
      `SELECT id, entity_type, entity_id, entity_name, actor_name, ip, user_agent, previous_values, new_values
         FROM audit_logs WHERE gym_id = ? AND id > ? AND (${where.join(' OR ')})
        ORDER BY id LIMIT ${PAGE_SIZE}`,
      [gymId, lastId, ...params]);
    for (const row of rows) {
      lastId = Number(row.id);
      const change = redactAuditRow(
        { ...row, previous_values: parsed(row.previous_values), new_values: parsed(row.new_values) }, person);
      if (!change) continue;
      const columns = Object.entries(change);
      await db.query(
        `UPDATE audit_logs SET ${columns.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`,
        [...columns.map(([c, v]) => (c.endsWith('_values') && v != null ? JSON.stringify(v) : v ?? null)), row.id]);
    }
    if (rows.length < PAGE_SIZE) return;
  }
}

/** Tables of money documents: they keep the data they were issued with. */
const MONEY_TABLES: readonly string[] = ['billing_events', 'payment_requests', 'purchases'];

/** Removes the person's name from the "created / modified / deleted by" text of the gym's records. */
async function redactAuthorship(person: AuditPerson, gymId: string): Promise<void> {
  if (person.uniqueNames.length === 0) return;
  const tables = AUDITED_TABLES.filter((t) => !MONEY_TABLES.includes(t));
  const { rows } = await db.query<{ t: string; c: string }>(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME IN ('created_by', 'modified_by', 'deleted_by', 'verification_checked_by', 'last_viewed_by')
        AND TABLE_NAME IN (${tables.map(() => '?').join(', ')})
        AND TABLE_NAME IN (SELECT TABLE_NAME FROM information_schema.COLUMNS
                            WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'gym_id')`,
    [...tables]);
  for (const { t, c } of rows) {
    await db.query(
      `UPDATE ${t} SET ${c} = ? WHERE gym_id = ? AND ${c} IN (${person.uniqueNames.map(() => '?').join(', ')})`,
      [ANONYMIZED, gymId, ...person.uniqueNames]);
  }
}

/** The second step for one person whose first step has run. */
export async function anonymizePerson(kind: PersonKind, id: number, gymId: string): Promise<void> {
  // Before the record itself: while it still holds the name, a failed run can start again.
  const person = await loadAuditPerson(kind, id, gymId);
  await redactAuditLog(person, gymId);
  await redactAuthorship(person, gymId);

  const columns = Object.entries(anonymizedColumns(kind, id));
  await db.transaction(async (tx) => {
    if (kind === 'member') {
      // A Member alone in their family gave it their own name (`createSoloFamily()`).
      await tx.query(
        `UPDATE families f JOIN family_members fm ON fm.family_id = f.id AND fm.is_owner = 1
            SET f.name = ?, f.modified_at = UTC_TIMESTAMP(), f.modified_by = ?
          WHERE fm.member_id = ? AND f.gym_id = ? AND f.name IN (${person.names.map(() => '?').join(', ')})`,
        [ANONYMIZED, SYSTEM_ACTOR, id, gymId, ...person.names]);
      await tx.query('UPDATE job_run_report_rows SET member_name = NULL WHERE gym_id = ? AND member_id = ?', [gymId, String(id)]);
    } else {
      await tx.query(
        `UPDATE job_run_report_rows SET entity_name = NULL
          WHERE gym_id = ? AND entity_id = ? AND related_entity_name = ?`, [gymId, String(id), STAFF_REPORT_LABEL]);
    }
    await tx.query(
      `UPDATE ${PERSON_TABLES[kind]}
          SET ${columns.map(([c]) => `${c} = ?`).join(', ')}, personal_data_anonymized_at = UTC_TIMESTAMP(),
              modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ? AND deleted_at IS NOT NULL AND personal_data_erased_at IS NOT NULL`,
      [...columns.map(([, v]) => v), SYSTEM_ACTOR, id, gymId]);
    await tx.query(
      `INSERT INTO audit_logs (gym_id, actor_name, action, entity_type, entity_id, entity_name, source)
       VALUES (?, ?, 'anonymize', ?, ?, ?, 'system')`,
      [gymId, SYSTEM_ACTOR, kind, String(id), ANONYMIZED]);
  });
}

// ── The job ──────────────────────────────────────────────────────────────────

const STAFF_REPORT_LABEL = 'Staff';

interface Candidate {
  id: number;
  gym_id: string;
  gym_name: string | null;
  name: string;
  erase_due: number;
  anonymize_due: number;
}

/** Deleted records with a step due, one page after `lastId`. */
async function loadCandidates(
  kind: PersonKind, config: RetentionConfig, gymId: string | null, lastId: number,
): Promise<Candidate[]> {
  const eraseDue = 'p.personal_data_erased_at IS NULL AND p.deleted_at <= UTC_TIMESTAMP() - INTERVAL ? DAY';
  const anonymizeDue = 'p.personal_data_anonymized_at IS NULL AND p.deleted_at <= UTC_TIMESTAMP() - INTERVAL ? YEAR';
  const { rows } = await db.query<Candidate>(
    `SELECT p.id, p.gym_id, g.name AS gym_name, ${nameSql(kind)} AS name,
            (${eraseDue}) AS erase_due, (${anonymizeDue}) AS anonymize_due
       FROM ${PERSON_TABLES[kind]} p JOIN gyms g ON g.id = p.gym_id
      WHERE p.deleted_at IS NOT NULL AND p.id > ? ${gymId ? 'AND p.gym_id = ?' : ''}
        AND ((${eraseDue}) OR (${anonymizeDue}))
      ORDER BY p.id LIMIT ${PAGE_SIZE}`,
    [config.eraseAfterDays, config.anonymizeAfterYears, lastId, ...(gymId ? [gymId] : []),
      config.eraseAfterDays, config.anonymizeAfterYears]);
  return rows;
}

const SKIP_TEXT: Record<RetentionSkip, string> = {
  active_plan: 'Skipped: the member still has a plan in force',
  open_debt: 'Skipped: the member has an unpaid or pending payment',
};

personalDataRetentionRouter.post('/run', async (req: Request, res: Response) => {
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || req.headers['x-internal-secret'] !== expected) return res.status(401).json({ error: 'Unauthorized' });

  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  const sandbox = options.mode === 'sandbox';
  const config = retentionConfig();
  const jobRunId = await startJobRun('personal_data_retention', options);
  const periods = { enabled: config.enabled, erase_after_days: config.eraseAfterDays, anonymize_after_years: config.anonymizeAfterYears };

  if (!config.enabled && !sandbox) {
    const body = { ...periods, erased: 0, anonymized: 0, skipped: 0, failed: 0, capped: false };
    await finishJobRun(jobRunId, 'skipped', { httpStatus: 200, details: body });
    return res.json(body);
  }

  const report = options.mode ? new JobReport(jobRunId) : null;
  const counts = { erased: 0, anonymized: 0, skipped: 0, failed: 0 };
  let changed = 0;
  let capped = false;
  try {
    for (const kind of ['member', 'staff'] as const) {
      let lastId = 0;
      for (;;) {
        const page = await loadCandidates(kind, config, options.gymId, lastId);
        for (const c of page) {
          if (changed >= PERSONAL_DATA_MAX_PER_RUN) { capped = true; break; }
          lastId = Number(c.id);
          const outcome = await handle(kind, c, sandbox);
          if (outcome.status === 'processed') {
            changed += 1;
            if (outcome.erased) counts.erased += 1;
            if (outcome.anonymized) counts.anonymized += 1;
          } else {
            counts[outcome.status] += 1;
            if (outcome.status === 'failed') {
              req.log.error({ kind, id: c.id, gym_id: c.gym_id, err: outcome.message }, 'personal data retention: record failed');
            }
          }
          // An anonymized person is not named in the report of the run that did it.
          const name = !sandbox && outcome.anonymized ? null : c.name;
          await report?.add({
            gym_id: c.gym_id, gym_name: c.gym_name,
            member_id: kind === 'member' ? c.id : null, member_name: kind === 'member' ? name : null,
            entity_name: kind === 'staff' ? name : null, entity_id: kind === 'staff' ? c.id : null,
            related_entity_name: kind === 'staff' ? STAFF_REPORT_LABEL : null, related_entity_id: null,
            process_status: outcome.status, amount: null, provider_status: null, provider_message: null,
            internal_message: outcome.message,
          });
        }
        if (capped || page.length < PAGE_SIZE) break;
      }
      if (capped) break;
    }
    await report?.flush();
    // The unit is one person: a run may take both steps for the same one.
    const metrics = buildOutcomeMetrics({ updated: changed, skipped: counts.skipped, failed: counts.failed });
    const body = { ...periods, ...counts, capped, metrics, ...(options.mode ? { mode: options.mode } : {}) };
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: body });
    req.log.info(body, 'personal data retention run');
    res.json(body);
  } catch (err) {
    await report?.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err, details: { ...periods, ...counts } });
    req.log.error({ err: (err as Error).message }, 'personal data retention run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});

interface Outcome {
  status: 'processed' | 'skipped' | 'failed';
  erased: boolean;
  anonymized: boolean;
  message: string;
}

/** The steps due for one person; a Sandbox only says which they are. */
async function handle(kind: PersonKind, c: Candidate, sandbox: boolean): Promise<Outcome> {
  const eraseDue = Number(c.erase_due) === 1;
  const anonymizeDue = Number(c.anonymize_due) === 1;
  let erased = false;
  try {
    const skip = await skipReason(db, kind, c.id, c.gym_id);
    if (skip) return { status: 'skipped', erased, anonymized: false, message: SKIP_TEXT[skip] };
    if (!sandbox) {
      if (eraseDue || anonymizeDue) {
        // The second step never runs on a record the first one has not been through.
        const result = await erasePerson(kind, c.id, c.gym_id, null);
        // Restored, or given a plan or a debt, since the page was read.
        if (result !== 'erased' && result !== 'already_erased') {
          return { status: 'skipped', erased, anonymized: false, message: result === 'not_found' ? 'Skipped: no longer deleted' : SKIP_TEXT[result] };
        }
        erased = result === 'erased';
      }
      if (anonymizeDue) await anonymizePerson(kind, c.id, c.gym_id);
    }
    const steps = [eraseDue && 'personal data erased', anonymizeDue && 'record anonymized'].filter(Boolean).join(' and ');
    return {
      status: 'processed', erased: eraseDue, anonymized: anonymizeDue,
      message: sandbox ? `Would be done: ${steps} (nothing written)` : `Done: ${steps}`,
    };
  } catch (err) {
    return { status: 'failed', erased, anonymized: false, message: `Failed, retried on the next run: ${safeErrorSummary(err)}` };
  }
}
