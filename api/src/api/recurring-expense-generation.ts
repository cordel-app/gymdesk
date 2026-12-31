// #4833 stage 4, #4886 — turning one occurrence of a recurring expense into an expense: the one
// implementation, for a person's `POST /recurring-expenses/:id/generate` and for the daily job.
import { Router } from 'express';
import { recurringExpenseIsFinished, addDays, catchUpFrom, occurrenceAfter, occurrenceFrom, type RecurringSchedule } from '../domain/recurringExpenses';
import { buildOutcomeMetrics } from '../domain/jobRuns';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { resolveTimeZone, todayInZone } from '../domain/homeDashboard';
import { recordGymPlatformAuditIn } from '../infra/audit';
import { db, type Tx } from '../infra/db';
import { isFeatureEnabled } from '../infra/featureFlags';
import { finishJobRun, startJobRun } from '../infra/job-run-log';
import { notFound } from './expense-lines';

// ─── One template ────────────────────────────────────────────────────────────

export interface LockedTemplate extends RecurringSchedule {
  id: number;
  name: string;
  status: string;
  supplier_id: number | null;
  next_occurrence_date: string;
  end_date: string | null;
  payment_method: string | null;
  payment_terms_days: number | null;
}

/** Every write of a template, or of an expense from it, locks it first: two of them cannot generate one occurrence twice. */
export async function lockTemplate(tx: Tx, gymId: string, id: unknown): Promise<LockedTemplate> {
  const { rows } = await tx.query<LockedTemplate>(
    `SELECT id, name, status, supplier_id, frequency, interval_count, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date,
            DATE_FORMAT(next_occurrence_date, '%Y-%m-%d') AS next_occurrence_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date,
            payment_method, payment_terms_days
       FROM recurring_expenses WHERE id = ? AND gym_id = ? AND deleted_at IS NULL FOR UPDATE`, [id, gymId]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

/** Whether the occurrence already has an expense that is neither cancelled nor deleted. */
export async function occurrenceHasExpense(tx: Tx, gymId: string, templateId: number, date: string): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM expenses WHERE gym_id = ? AND recurring_expense_id = ? AND occurrence_date = ?
        AND deleted_at IS NULL AND status <> 'cancelled' LIMIT 1`, [gymId, templateId, date]);
  return rows.length > 0;
}

export async function moveNextOccurrence(tx: Tx, gymId: string, templateId: number, date: string, actor: string | null): Promise<void> {
  await tx.query(
    `UPDATE recurring_expenses SET next_occurrence_date = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
      WHERE id = ? AND gym_id = ?`, [date, actor, templateId, gymId]);
}

/** Creates the draft of the template's next occurrence, with what the template has now, and moves it to the following one. */
export async function generateNextExpense(
  tx: Tx, gymId: string, template: LockedTemplate, actor: string | null,
): Promise<{ expenseId: number; date: string; nextDate: string }> {
  const date = template.next_occurrence_date;
  const dueDate = template.payment_terms_days === null ? null : addDays(date, template.payment_terms_days);
  const { insertId } = await tx.query(
    `INSERT INTO expenses (gym_id, name, supplier_id, recurring_expense_id, occurrence_date, issue_date, due_date,
                           payment_method, payment_terms_days, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
    [gymId, template.name, template.supplier_id, template.id, date, date, dueDate, template.payment_method, template.payment_terms_days, actor]);
  await tx.query(
    `INSERT INTO expense_lines
       (gym_id, expense_id, created_by, category_id, position, description, quantity, unit_price, discount_percent,
        base_amount, tax_rate, tax_amount, deductible_tax_rate, deductible_tax_amount)
     SELECT gym_id, ?, ?, category_id, position, description, quantity, unit_price, discount_percent,
            base_amount, tax_rate, tax_amount, deductible_tax_rate, deductible_tax_amount
       FROM recurring_expense_lines
      WHERE gym_id = ? AND recurring_expense_id = ? AND deleted_at IS NULL ORDER BY position, id`,
    [insertId, actor, gymId, template.id]);
  const nextDate = occurrenceAfter(template, date);
  await moveNextOccurrence(tx, gymId, template.id, nextDate, actor);
  return { expenseId: insertId, date, nextDate };
}

/** The two audit rows of a generated expense: the template's and the expense's. */
export const generationAudit = (template: Pick<LockedTemplate, 'id' | 'name'>, done: { expenseId: number; date: string; nextDate: string }) => [
  {
    action: 'generate', entityType: 'recurring_expense' as const, entityId: template.id, entityName: template.name,
    previous: { next_occurrence_date: done.date }, next: { next_occurrence_date: done.nextDate, expense_id: done.expenseId },
  },
  {
    action: 'create', entityType: 'expense' as const, entityId: done.expenseId, entityName: template.name,
    next: { recurring_expense_id: template.id, occurrence_date: done.date, status: 'draft' },
  },
];

// ─── The daily job ───────────────────────────────────────────────────────────

const PAGE_SIZE = 200;
const FEATURE = 'finance.expenses.expenses.recurring';

interface Candidate { id: number; gym_id: string; time_zone: string | null }

/** Templates that may have an occurrence due somewhere in the world today, one page after `lastId`. */
async function loadCandidates(lastId: number): Promise<Candidate[]> {
  const { rows } = await db.query<Candidate>(
    `SELECT r.id, r.gym_id, g.time_zone
       FROM recurring_expenses r JOIN gyms g ON g.id = r.gym_id
      WHERE r.id > ? AND r.deleted_at IS NULL AND r.status = 'active' AND g.deleted_at IS NULL
        AND r.next_occurrence_date <= UTC_DATE() + INTERVAL 1 DAY
        AND (r.end_date IS NULL OR r.next_occurrence_date <= r.end_date)
      ORDER BY r.id LIMIT ${PAGE_SIZE}`, [lastId]);
  return rows;
}

/**
 * Handles the template's next occurrence if it is due on `today`, the gym's own date, and says
 * whether there may be another one after it. One transaction per occurrence, its audit included.
 */
async function generateDue(gymId: string, templateId: number, today: string): Promise<'created' | 'skipped' | 'done'> {
  return db.transaction(async (tx) => {
    const template = await lockTemplate(tx, gymId, templateId);
    const date = template.next_occurrence_date;
    if (template.status !== 'active' || date > today || recurringExpenseIsFinished(template)) return 'done';
    // Long past ones (the template was inactive, or the section off) are left out, never made up for.
    const oldest = catchUpFrom(today);
    if (date < oldest) {
      await moveNextOccurrence(tx, gymId, template.id, occurrenceFrom(template, oldest), SYSTEM_ACTOR);
      return 'skipped';
    }
    if (await occurrenceHasExpense(tx, gymId, template.id, date)) {
      await moveNextOccurrence(tx, gymId, template.id, occurrenceAfter(template, date), SYSTEM_ACTOR);
      return 'skipped';
    }
    const done = await generateNextExpense(tx, gymId, template, SYSTEM_ACTOR);
    for (const row of generationAudit(template, done)) {
      await recordGymPlatformAuditIn(tx, null, gymId, { ...row, source: 'system', actor: { userId: null, name: SYSTEM_ACTOR } });
    }
    return 'created';
  });
}

export const recurringExpenseGenerationRouter = Router();

/**
 * The job `recurring_expense_generation`: every active template's occurrences up to its gym's
 * today, each as a draft expense. It may run any number of times a day. Its unit is the occurrence;
 * a template that fails counts as one `failed` and is tried again on the next run.
 */
recurringExpenseGenerationRouter.post('/run', async (req, res) => {
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || req.headers['x-internal-secret'] !== expected) return res.status(401).json({ error: 'Unauthorized' });
  const jobRunId = await startJobRun('recurring_expense_generation');
  const counts = { created: 0, skipped: 0, failed: 0 };
  try {
    for (let lastId = 0; ;) {
      const page = await loadCandidates(lastId);
      for (const c of page) {
        lastId = Number(c.id);
        try {
          if (!(await isFeatureEnabled(FEATURE, c.gym_id))) continue;
          const today = todayInZone(resolveTimeZone(c.time_zone));
          for (let outcome = await generateDue(c.gym_id, c.id, today); outcome !== 'done'; outcome = await generateDue(c.gym_id, c.id, today)) {
            counts[outcome] += 1;
          }
        } catch (err) {
          // Deleted since the page was read.
          if ((err as { status?: number }).status === 404) continue;
          counts.failed += 1;
          req.log.error({ recurring_expense_id: c.id, gym_id: c.gym_id, err: (err as Error).message }, 'recurring expense generation: template failed');
        }
      }
      if (page.length < PAGE_SIZE) break;
    }
    const body = { ...counts, metrics: buildOutcomeMetrics(counts) };
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: body });
    req.log.info(body, 'recurring expense generation run');
    res.json(body);
  } catch (err) {
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err, details: counts });
    req.log.error({ err: (err as Error).message }, 'recurring expense generation run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});
