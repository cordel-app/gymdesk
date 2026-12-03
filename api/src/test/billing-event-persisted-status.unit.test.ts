import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  PERSISTED_BILLING_EVENT_STATUSES, onScheduleSql, persistedBillingEventStatus, persistedBillingEventStatusSql,
  type PersistedStatusInput,
} from '../domain/billingEventPersistedStatus';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration = require('../infra/migrations/524_billing_events_status.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration531 = require('../infra/migrations/531_drop_billing_events_is_scheduled.js');

const base: PersistedStatusInput = {
  eventType: 'recurring_payment', cancelled: false, onSchedule: false, overdue: false,
  latestAttemptStatus: null, latestAttemptMethod: null, productSetStatus: 'active',
};
const st = (o: Partial<PersistedStatusInput>) => persistedBillingEventStatus({ ...base, ...o });

describe('persisted Billing Event status rule (#3816 stage 1)', () => {
  it('a scheduled obligation with no attempt is scheduled, overdue when marked', () => {
    expect(st({ onSchedule: true })).toBe('scheduled');
    expect(st({ onSchedule: true, overdue: true })).toBe('overdue');
  });

  it('an expired or failed attempt on a still-scheduled obligation leaves it scheduled', () => {
    expect(st({ onSchedule: true, latestAttemptStatus: 'expired', latestAttemptMethod: 'provider' })).toBe('scheduled');
    expect(st({ onSchedule: true, latestAttemptStatus: 'failed', latestAttemptMethod: 'provider' })).toBe('scheduled');
  });

  it('an attempt in progress is pending, even on a scheduled obligation', () => {
    expect(st({ onSchedule: true, latestAttemptStatus: 'pending', latestAttemptMethod: 'provider' })).toBe('pending');
    expect(st({ eventType: 'failed_billing', latestAttemptStatus: 'pending', overdue: true })).toBe('pending');
  });

  it('a completed attempt is paid; a completed waive attempt or a waived type is waived', () => {
    expect(st({ latestAttemptStatus: 'completed', latestAttemptMethod: 'provider' })).toBe('paid');
    expect(st({ latestAttemptStatus: 'completed', latestAttemptMethod: 'cash' })).toBe('paid');
    expect(st({ eventType: 'waived_billing', latestAttemptStatus: 'completed', latestAttemptMethod: 'waive' })).toBe('waived');
    expect(st({ eventType: 'waived_billing' })).toBe('waived');
  });

  it('a definite failure is failed (overdue when marked), with or without an attempt', () => {
    expect(st({ eventType: 'failed_billing', latestAttemptStatus: 'failed', latestAttemptMethod: 'provider' })).toBe('failed');
    expect(st({ eventType: 'failed_billing' })).toBe('failed');
    expect(st({ eventType: 'failed_billing', overdue: true })).toBe('overdue');
    expect(st({ eventType: 'payment_recorded', latestAttemptStatus: 'expired' })).toBe('failed');
  });

  it('cancellation wins over every payment result', () => {
    expect(st({ cancelled: true, latestAttemptStatus: 'completed', latestAttemptMethod: 'provider' })).toBe('cancelled');
    expect(st({ cancelled: true, onSchedule: true })).toBe('cancelled');
  });

  it('#3864: the 24-hour checkout expiry is expired_24h, never cancelled', () => {
    expect(st({ cancelled: true, expired: true, latestAttemptStatus: 'expired_24h', latestAttemptMethod: 'provider' })).toBe('expired_24h');
    // A late payment recorded on the expired attempt does not move it.
    expect(st({ cancelled: true, expired: true, latestAttemptStatus: 'completed', latestAttemptMethod: 'provider' })).toBe('expired_24h');
    // A cancellation without the expiry stamp stays cancelled.
    expect(st({ cancelled: true, latestAttemptStatus: 'expired', latestAttemptMethod: 'provider' })).toBe('cancelled');
    // A page-token expiry on an open event is a failed attempt, not a 24-hour expiry.
    expect(st({ latestAttemptStatus: 'expired', latestAttemptMethod: 'provider' })).toBe('failed');
  });

  it('an initial event with no attempt awaits payment while its set is pending payment', () => {
    expect(st({ eventType: 'payment_recorded', productSetStatus: 'pending_payment' })).toBe('pending');
    expect(st({ eventType: 'payment_recorded', productSetStatus: 'active' })).toBe('paid');
    expect(st({ eventType: 'product_purchase', productSetStatus: null })).toBe('paid');
  });

  it('a row that records no obligation has no status', () => {
    expect(st({ eventType: 'adjustment' })).toBeNull();
    expect(st({ eventType: 'status_changed' })).toBeNull();
    expect(st({ eventType: 'card_verification' })).toBeNull();
  });

  it('answers only statuses the CHECK admits', () => {
    expect(PERSISTED_BILLING_EVENT_STATUSES).toEqual(
      ['scheduled', 'pending', 'failed', 'paid', 'waived', 'cancelled', 'overdue', 'expired_24h']);
    // #3864: migration 532 widened the CHECK with `expired_24h`.
    const migrationText = fs.readFileSync(path.resolve(__dirname, '../infra/migrations/532_expired_24h_status.js'), 'utf8');
    const beNew = /const BE_NEW = "([^"]+)"/.exec(migrationText)?.[1] ?? '';
    for (const s of PERSISTED_BILLING_EVENT_STATUSES) expect(beNew).toContain(`'${s}'`);
  });

  it("migration 524's backfill expression is the module's rule (stage 6's flag, before #3864's expired branch)", () => {
    const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
    // #3864 added one first branch (`expired_at` → `expired_24h`), which migration 532 backfills on its
    // own, and the `expired_24h` attempt status, which no row held when migration 524 ran.
    // #3816 stage 6: the rule reads the on-schedule expression where 524 read `is_scheduled = 1`.
    const withoutExpired = persistedBillingEventStatusSql('be')
      .replace("WHEN be.expired_at IS NOT NULL THEN 'expired_24h'", '')
      .replace("'expired', 'expired_24h', 'cancelled'", "'expired', 'cancelled'");
    const ruleWithFlag = norm(withoutExpired).replace(norm(onScheduleSql('be')), 'be.is_scheduled = 1');
    expect(norm(migration.STATUS_SQL)).toBe(ruleWithFlag);
  });

  it("migration 531's on-schedule expression is the module's", () => {
    const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
    expect(norm(migration531.ON_SCHEDULE_SQL)).toBe(norm(onScheduleSql('be')));
  });
});

// The gate: every statement that changes what the rule reads (an attempt's status or
// event link, an event's type, scheduled flag, cancellation, Overdue mark or set) is
// followed by a re-derivation — a direct sync, or one of the hooks that sync
// (`recordPaymentAttempt()`, `recordPaymentOutcomeAudit()`,
// `recordBillingEventCreatedAudit()`), or it runs inside `withBillingEventAudit()`.
const ROOT = path.resolve(__dirname, '..');
const COVERS = ['syncBillingEventStatus', 'recordPaymentAttempt(', 'recordPaymentOutcomeAudit(', 'recordBillingEventCreatedAudit('];

/**
 * Writes that change nothing the rule reads, each with its reason. Keyed by file;
 * the value is how many such statements the file holds.
 */
const EXEMPT: Record<string, { count: number; reason: string }> = {
  // Refund rows carry no `billing_event_id`: they are never an event's attempt.
  'api/billing-event-refunds.ts': { count: 4, reason: 'refund rows only' },
  // A Pay-now request the set names with no event (`product_sets.payment_request_id`).
  'api/product-set-cancellation.ts': { count: 2, reason: 'requests with no Billing Event' },
  // The webhook's completed (purchase) and failed/expired branches return through
  // `settled()`, which calls `recordPaymentOutcomeAudit()` (and so re-derives) for them.
  'api/payment-settlement.ts': { count: 2, reason: 'settled() re-derives' },
};

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'test' && e.name !== 'scripts' && e.name !== 'migrations') out.push(...sources(p)); }
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

const STATEMENT = /(INSERT INTO (?:payment_requests|billing_events)\s*\(|UPDATE (?:payment_requests|billing_events)\b[^`'"]*?\bSET\b)([\s\S]{0,600}?)(?:`|'\s*,|'\))/g;
const RELEVANT_SET = /\b(status|billing_event_id|source|event_type|cancelled_at|overdue_at|product_set_id)\s*=/;

describe('persisted Billing Event status gate (#3816 stage 1)', () => {
  it('every write of what the rule reads is followed by a re-derivation', () => {
    const uncovered: Record<string, string[]> = {};
    let seen = 0;
    for (const file of sources(ROOT)) {
      const rel = path.relative(ROOT, file);
      if (rel === 'api/billing-event-persisted-status.ts') continue;
      const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      let m: RegExpExecArray | null;
      STATEMENT.lastIndex = 0;
      while ((m = STATEMENT.exec(text))) {
        const isInsert = m[1].startsWith('INSERT');
        if (!isInsert && !RELEVANT_SET.test(m[2].split(/\bWHERE\b/)[0])) continue;
        seen += 1;
        const before = text.slice(Math.max(0, m.index - 500), m.index);
        const after = text.slice(m.index, m.index + 2500);
        const wrapped = before.includes('withBillingEventAudit(');
        if (wrapped || COVERS.some((c) => after.includes(c))) continue;
        (uncovered[rel] ??= []).push(String(text.slice(0, m.index).split('\n').length));
      }
    }
    expect(seen).toBeGreaterThan(30);
    const unexplained = Object.entries(uncovered)
      .filter(([file, lines]) => (EXEMPT[file]?.count ?? 0) !== lines.length)
      .map(([file, lines]) => `${file} @ ${lines.join(', ')}`);
    expect(unexplained).toEqual([]);
  });
});
