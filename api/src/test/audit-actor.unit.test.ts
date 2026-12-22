import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import {
  AUDITED_TABLES,
  AUDIT_ACTOR_MAX_LENGTH,
  auditActorField,
  createdAuditValues,
  deletedAuditSet,
  modifiedAuditSet,
  resolveMutationActor,
  resolvePlatformActor,
  resolveRequestActor,
  resolveSystemActor,
  restoredAuditSet,
} from '../domain/auditActor';

describe('resolveMutationActor (#1182 stage 1)', () => {
  it('stores a normal actor as their plain name', () => {
    expect(resolveMutationActor({ actorName: 'Pedro' })).toBe('Pedro');
    expect(resolveMutationActor({ actorName: '  Pedro  ' })).toBe('Pedro');
  });

  it('keeps the real actor and the impersonation context', () => {
    expect(resolveMutationActor({ actorName: 'Oscar', impersonatedActorName: 'Pedro' }))
      .toBe('Oscar (impersonating Pedro)');
  });

  it('still records the impersonation when the target has no name', () => {
    expect(resolveMutationActor({ actorName: 'Oscar', impersonating: true, impersonatedActorName: null }))
      .toBe('Oscar (impersonating)');
  });

  it('never invents an actor', () => {
    expect(resolveMutationActor({ actorName: null })).toBeNull();
    expect(resolveMutationActor({ actorName: '   ' })).toBeNull();
    expect(resolveMutationActor({ actorName: undefined, impersonatedActorName: 'Pedro' })).toBeNull();
  });

  it('fits the column', () => {
    const long = 'x'.repeat(500);
    expect(resolveMutationActor({ actorName: long })!.length).toBe(AUDIT_ACTOR_MAX_LENGTH);
  });

  it('reads a tenant context, impersonating only when the header was honoured', () => {
    expect(resolveRequestActor({ actorName: 'Pedro' })).toBe('Pedro');
    expect(resolveRequestActor({
      actorName: 'Oscar', impersonatedUserId: 'member:7', impersonatedActorName: 'Pedro',
    })).toBe('Oscar (impersonating Pedro)');
  });

  it('names the superadmin on a platform request and the system on a run', () => {
    expect(resolvePlatformActor('Oscar')).toBe('Oscar');
    expect(resolvePlatformActor(null)).toBeNull();
    expect(resolveSystemActor()).toBe('System');
  });
});

describe('audit column helpers', () => {
  it('writes created_by only; the clock stays the database default', () => {
    expect(createdAuditValues('Pedro')).toEqual({ created_by: 'Pedro' });
  });

  it('modify, delete and restore write both halves of their pair from the DB clock', () => {
    expect(modifiedAuditSet('Pedro')).toEqual({ sql: 'modified_at = UTC_TIMESTAMP(), modified_by = ?', params: ['Pedro'] });
    expect(deletedAuditSet('Pedro')).toEqual({ sql: 'deleted_at = UTC_TIMESTAMP(), deleted_by = ?', params: ['Pedro'] });
    const restored = restoredAuditSet('Pedro');
    expect(restored.sql).toContain('deleted_at = NULL');
    expect(restored.sql).toContain('deleted_by = NULL');
    expect(restored.params).toEqual(['Pedro']);
  });

  it('reports one plain-text shape, null when unknown', () => {
    expect(auditActorField('Oscar (impersonating Pedro)')).toBe('Oscar (impersonating Pedro)');
    expect(auditActorField('')).toBeNull();
    expect(auditActorField(undefined)).toBeNull();
  });
});

describe('gate: audited tables', () => {
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return f === 'test' || f === 'migrations' ? [] : sources(p);
      return p.endsWith('.ts') ? [p] : [];
    });
  }

  it('every INSERT into a registered table names created_by', () => {
    const offenders: string[] = [];
    for (const file of sources(join(__dirname, '..'))) {
      const text = readFileSync(file, 'utf-8');
      for (const table of AUDITED_TABLES) {
        const re = new RegExp(`INSERT\\s+(?:IGNORE\\s+)?INTO\\s+${table}\\b([\\s\\S]*?)(?:VALUES|SELECT)`, 'gi');
        for (const m of text.matchAll(re)) {
          if (!/\bcreated_by\b/.test(m[1])) offenders.push(`${file}: ${table}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  /**
   * A statement that changes a row's business content records who did it. A
   * purely technical write (a counter, a cache column, a re-ordering) is
   * declared here with the reason, never skipped silently.
   */
  const TECHNICAL_UPDATES: Array<{ file: string; table: string; why: string }> = [
    { file: 'api/plan-assignment-lifecycle.ts', table: 'plan_allowance_renewals', why: '#2125 M6b-4: moveSessionLedger() re-points a renewal at the matching line of the lifecycle copy of its plan snapshot; an append-only ledger row carries created_by only and nothing about the renewal changes' },
    { file: 'api/me.ts', table: 'members', why: 'POST /me/link: the member linking their own Clerk account (clerk_user_id, invitation_id, enrolled_at), not a content edit' },
    { file: 'api/member-account-links.ts', table: 'members', why: '#3859: POST /me/link/account-link — the member linking their own Clerk account (clerk_user_id, invitation_id, enrolled_at), as above' },
    { file: 'api/theme-asset-key-migration.ts', table: 'themes', why: '#3917 stage 2: the operator script re-points an asset key at the copy under the slug-based folder; the Theme itself is not edited' },
    { file: 'api/member-image-storage.ts', table: 'members', why: 'image_url re-point after a rename; the PUT that triggered it already recorded modified_by' },
    { file: 'api/product-image-storage.ts', table: 'products', why: 'image_url re-point after a rename; the PUT that triggered it already recorded modified_by' },
    { file: 'api/promotion-image-storage.ts', table: 'promotions', why: 'image_url re-point after a rename; the PUT that triggered it already recorded modified_by' },
    { file: 'api/gym-default-personal-goals.ts', table: 'personal_goals', why: 'image references written right after the same import inserted the row (which carries created_by)' },
    { file: 'api/product-display-order.ts', table: 'products', why: '#3990: the display position staff set by dragging a Product; a sort key, not an edit of the product' },
    { file: 'api/professional-service-display-order.ts', table: 'professional_services', why: '#4303: the display position staff set by dragging a Professional Service; a sort key, not an edit of the service' },
    { file: 'api/promotion-display-order.ts', table: 'promotions', why: '#4491: the display position staff set by dragging a Promotion; a sort key, not an edit of the promotion' },
    { file: 'api/plan-display-order.ts', table: 'membership_plans', why: '#3989: the display position staff set by dragging a Plan; a sort key, not an edit of the plan' },
    { file: 'api/plan-image-storage.ts', table: 'membership_plans', why: 'image_url re-point after a rename; the PUT that triggered it already recorded modified_by' },
    { file: 'api/professional-service-image-storage.ts', table: 'professional_services', why: 'image references re-point after a rename; the PUT that triggered it already recorded modified_by' },
    { file: 'api/space-image-storage.ts', table: 'spaces', why: 'image references re-point after a rename; the PUT that triggered it already recorded modified_by' },
    { file: 'api/center-image-storage.ts', table: 'centers', why: 'image references re-point after a rename; the PUT that triggered it already recorded modified_by' },
    { file: 'api/base-product-image-storage.ts', table: 'base_products', why: 'image references re-point after a rename; the PUT that triggered it already recorded modified_by' },
    { file: 'api/payment-method-image-storage.ts', table: 'base_payment_methods', why: 'image references re-point after a rename; the PUT that triggered it already recorded modified_by' },
    { file: 'api/staff-image-storage.ts', table: 'staff', why: 'image references re-point after a rename; the PUT that triggered it already recorded modified_by' },
    { file: 'api/billing-event-persisted-status.ts', table: 'billing_events', why: 'persisted status re-derived from the write that just changed the event or its attempt (#3816 stage 1); that write records the modifier' },
    { file: 'api/checkout-deadline.ts', table: 'billing_events', why: '#3865: the checkout deadline (expires_at) set when the event is created and restarted by the attempt just inserted; a clock, not a business edit of the event' },
    { file: 'api/payment-attempt.ts', table: 'billing_events', why: 'attempt_count bookkeeping for the attempt just inserted (#2451); a counter, not a business edit of the event' },
    { file: 'api/payment-attempt.ts', table: 'payment_requests', why: 'attempt position and payment-method snapshot written right after the same transaction inserted the row (#2451), which carries created_by' },
    { file: 'api/staff.ts', table: 'staff', why: 'gym_membership_id link/unlink bookkeeping when app access is granted or revoked' },
    { file: 'infra/staff-access.ts', table: 'staff', why: 'linkGymInvite(): a staff invitation accepted on an account that is already a linked Member moves staff.gym_membership_id from the placeholder onto that account\'s row — link bookkeeping, as above' },
    { file: 'api/themes.ts', table: 'themes', why: "clearing half of set-system-default; stamping it would touch every Base Theme's modified_at (the setting half records the actor)" },
    { file: 'api/training-plan-creation.ts', table: 'members', why: 'member_training_plan_id pointer, written with the assigned plan (stage 3 table)' },
    { file: 'api/service-consumption.ts', table: 'professional_service_consumptions', why: 'a ledger row is never edited: returned_at/returned_by is the return stamp of the append-only row' },
    { file: 'api/me-products.ts', table: 'payment_requests', why: 'billing_event_id link written right after the same transaction inserted the request and its event (both carry created_by)' },
    { file: 'api/cart-checkout.ts', table: 'payment_requests', why: 'billing_event_id link written right after the same transaction inserted the request and its event (#2949 stage 4)' },
    { file: 'api/payment-page.ts', table: 'payment_requests', why: 'page_token = NULL when the hosted page is opened: token consumption, not a change; the settle UPDATEs record modified_by' },
    { file: 'api/payment-transaction-updated-at.ts', table: 'payment_requests', why: '#4123: a processed provider read-back advances updated_at (Last Updated) only; no data changed, so no modifier' },
    { file: 'api/product-set-bridge.ts', table: 'billing_events', why: 'linkInitialPaymentToSet re-keys product_set_id/schedule_id/period_start on the first payment event inside the commit that already records the actor' },
    { file: 'api/product-set-checkout.ts', table: 'billing_events', why: '#2887 follow-up: ensureInitialEvent() releases the schedule period (schedule_id = NULL) a cancelled, unpaid initial event still held, so the new initial event can take it; a schedule re-key, not a business edit of the cancelled event' },
    { file: 'api/purchase-writer.ts', table: 'billing_events', why: '#3251 stage 2: insertPurchase() records the cart (purchase_id) on the purchase\'s own event in the transaction that created it; provenance, not a business edit' },
    { file: 'api/purchases.ts', table: 'purchases', why: '#3274: refreshCart() and the status sync move the cart\'s expires_at two hours ahead on a change of its contents; the cart clock, not a business edit (the change itself is audited where it is made)' },
    { file: 'api/purchases.ts', table: 'billing_events', why: '#3251 stage 2: stampEventPurchase() records a checkout\'s cart on the event it just wrote, and a merged cart moves its stamped rows; provenance, not a business edit' },
    { file: 'api/schedule-realignment.ts', table: 'billing_events', why: 'consolidateSetOwnerSchedules re-points an untouched event onto the surviving schedule of its cadence (#2125 M5c-2); a schedule re-key by the operator script, not a business edit of the event' },
    { file: 'infra/clerk-name-sync.ts', table: 'members', why: '#4451 stage 3: clears clerk_name_sync_pending once Clerk confirmed the name; bookkeeping of the sync, the save that changed the name already recorded modified_by' },
    { file: 'infra/clerk-account-links.ts', table: 'members', why: 'clerk_user_id = NULL on a Clerk account unlink: a cleanup path with no request actor' },
    { file: 'api/product-sets.ts', table: 'product_sets', why: 'status moves of a version; product_sets keeps only created_by (a version is replaced, never edited)' },
    { file: 'api/product-set-cancellation.ts', table: 'product_sets', why: '#2747: status move to cancelled; product_sets keeps only created_by, and the cancellation records its own cancelled_by beside cancelled_at' },
    { file: 'api/product-set-bridge.ts', table: 'product_sets', why: 'ends_at carried onto the Draft the bridge just created (#2125 N3b moved its assignment link onto the junction)' },
    { file: 'api/product-sets-router.ts', table: 'product_sets', why: 'payment_request_id pointer written with the attempt in the transaction that already moved the version (#1664)' },
    { file: 'api/product-set-projection.ts', table: 'product_sets', why: 'plan_assignment_id link written by the projection (#2125 M6b-46)' },
    { file: 'api/plan-assignment-sync.ts', table: 'product_sets', why: '#2125 M6b-36: plan_assignment_id linked and re-pointed at its assignment anchor (M6b-46 dropped user_membership_id); product_sets keeps only created_by and the version itself is not edited' },
    { file: 'api/product-set-checkout.ts', table: 'product_sets', why: 'payment_request_id link of the checkout' },
    { file: 'api/waived-initial-payment.ts', table: 'product_sets', why: '#3284 stage 4: payment_request_id link of the zero Initial Payment written with its waive attempt; product_sets keeps only created_by' },
    { file: 'api/recurring-purchase-draft.ts', table: 'product_sets', why: 'ends_at carried onto the Draft just created in the same transaction (created_by is recorded by createDraft)' },
    { file: 'api/family-member-move.ts', table: 'product_sets', why: '#4483 stage 2: membership_plan_id/ends_at of the Draft versions the Remove member move just created in the same transaction (created_by is recorded by createDraft); product_sets keeps only created_by and the removal is audited against the member' },
    { file: 'api/product-set-draft.ts', table: 'product_sets', why: 'membership_plan_id of a Draft set or cleared with the plan the member adds to or takes off it (#2496 stage 4); product_sets keeps only created_by and the edit is audited against the product_set' },
    { file: 'api/plan-pending-cancellation.ts', table: 'product_sets', why: '#3007 stage 2b: membership_plan_id of the version being activated follows the plans that remain once the marked ones are cancelled; product_sets keeps only created_by and the commit is audited by the status change of each plan' },
    { file: 'api/plan-pending-reactivation.ts', table: 'product_sets', why: '#3114: membership_plan_id of the version being activated follows the plans that are billable once the marked ones are reactivated, and the set is linked to the reactivated assignment it projects; product_sets keeps only created_by and the commit is audited by the status change of each plan' },
    { file: 'api/assignment-draft-set.ts', table: 'product_sets', why: 'mirrors starts_at/ends_at and the assignment link of a Draft from its assignment row' },
    { file: 'api/gym-training-plans.ts', table: 'member_training_plans', why: 'status/end_date when the new-plan flow expires existing plans; the actor is recorded on training_plans.modified_by in the same transaction' },
    { file: 'domain/exerciseDescriptionTranslations.ts', table: 'exercises', why: 'copies short_description onto a copy created in the same transaction, which already carries created_by' },
    { file: 'api/nutrition-goal-image-storage.ts', table: 'nutrition_goals', why: 'moves the image references onto the keys a rename builds, inside the rename PUT that records modified_by' },
    { file: 'api/training-plan-activation.ts', table: 'member_training_plans', why: 'activating a Draft (#3477; publish-version, #1969) completes the replaced assignment row; training_plans.modified_by records the actor in the same transaction (#1969)' },
    { file: 'api/training-plan-activation.ts', table: 'members', why: 'activating a Draft (#3477; publish-version, #1969) repoints member_training_plan_id to the new assignment; a pointer move, the actor is recorded on training_plans (#1969)' },
    { file: 'api/membership-plans.ts', table: 'membership_plans', why: 'copies center_access_mode onto the duplicate created in the same transaction, which already carries created_by (#2383)' },
    { file: 'api/training-plan-creation.ts', table: 'member_training_plans', why: 'status/end_date when a confirmed new plan supersedes the active one (#2573); the actor is recorded on training_plans.modified_by in the same transaction' },
    { file: 'api/plan-line-split-committed.ts', table: 'plan_allowance_renewals', why: '#2657 stage 4: the operator split of a committed Session line shares a renewal row out over the member lines (quantity only); the System rows it inserts carry created_by' },
    { file: 'api/plan-line-split-committed.ts', table: 'professional_service_consumptions', why: '#2657 stage 4: the operator split of a committed Session line re-points a spend onto the member line it now belongs to (source_reference_id only); the spend itself is not edited' },
    { file: 'api/assignment-lifecycle-writer.ts', table: 'user_memberships', why: '#2125 M6b-51c-3: the one writer of an assignment builds its SET list and names modified_by whenever the change carries an actor (every business caller passes one); only the projection\'s date mirror passes none, as it did before' },
    { file: 'api/member-training-plans.ts', table: 'member_training_plans', why: 'PATCH status/start_date/end_date transition; the status_change audit row records the actor' },
    { file: 'api/member-nutrition-plans.ts', table: 'member_nutrition_plans', why: '#4699: copies restrictions_frequency onto the duplicate or version Draft created in the same transaction, which already carries created_by' },
    { file: 'api/nutrition-plan-template-copy.ts', table: 'nutrition_plan_templates', why: '#4699: restrictions_frequency written with the copied content onto the template created in the same transaction, or restored by an edit session Cancel, which its discard_edits audit row records' },
  ];

  it('every business UPDATE of a registered table names modified_by or deleted_by', () => {
    const offenders: string[] = [];
    for (const file of sources(join(__dirname, '..'))) {
      const text = readFileSync(file, 'utf-8');
      for (const table of AUDITED_TABLES) {
        const re = new RegExp(`\\bUPDATE\\s+${table}\\b([\\s\\S]*?)\\bWHERE\\b`, 'gi');
        for (const m of text.matchAll(re)) {
          if (/\bmodified_by\b|\bdeleted_by\b/.test(m[1])) continue;
          const short = file.slice(join(__dirname, '..').length + 1);
          if (TECHNICAL_UPDATES.some((e) => e.file === short && e.table === table)) continue;
          offenders.push(`${short}: ${table}`);
        }
      }
    }
    expect([...new Set(offenders)]).toEqual([]);
  });

  it('every registered table has its three text columns in a migration', () => {
    const migrations = readdirSync(join(__dirname, '..', 'infra', 'migrations'))
      .filter((f) => /^26[4-8]_/.test(f))
      .map((f) => readFileSync(join(__dirname, '..', 'infra', 'migrations', f), 'utf-8'))
      .join('\n');
    // Created with the columns from the start (professional_service_* ledgers, #1227)
    // or renamed in place (feature_flags): no list entry in the migrations.
    const bornConformant = ['families', 'purchases', 'professional_service_adjustments', 'professional_service_consumptions', 'feature_flags', 'base_payment_methods', 'base_products', 'base_personal_goals', 'base_nutrition_goals', 'base_meals', 'base_nutrition_library_items', 'base_exercises', 'compliance_integrations', 'gym_tax_configs', 'compliance_credentials', 'plan_merchandise_grants'];
    for (const table of AUDITED_TABLES) {
      if (bornConformant.includes(table)) continue;
      expect(migrations).toContain(`'${table}'`);
    }
  });
});
