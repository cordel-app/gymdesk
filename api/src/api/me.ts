import { lineReasonsView } from '../domain/checkoutSummary';
import { confirmationRoute, noteConfirmation } from '../infra/cartConfirmation';
import type { LineReason } from '../domain/billingEventLines';
import { MEMBER_NAME_MAX_LENGTH, memberNameColumns, splitMemberName, type MemberName } from '../domain/memberName';
import { resolvedMembersAppFeatures } from '../domain/membersAppFeatures';
import { namesDirectAdjustment } from '../domain/lineDirectAdjustment';
import { storedTermsConditionsUrl } from '../domain/gymTermsConditionsUrl';
import { holdsPlace } from '../domain/bookingStatus';
import { sharesFamilyUnit } from '../domain/serviceSharingType';
import { effectiveEventCapacitySql } from '../domain/eventCapacity';
import { BASE_MEAL_JOIN_SQL, baseMealColumnsSql } from './base-meal-reference';
import { RUNNING_ASSIGNMENT_STATUSES_SQL } from '../domain/assignmentStatus';
import { splitPastBookingAttendees, type PastBookingAttendees } from '../domain/pastBookingAttendees';
import { familyWalletOf } from './family-wallet';
import { setCountError } from '../domain/exerciseSetCount';
import { metricValueError, recordedMetrics } from '../domain/exerciseMetrics';
import { sessionEntries } from '../domain/exerciseProgress';
import { configuredMetrics, insertLogSetsTx, isDuplicateEntryKey, logSetsSql, parseEntryKey } from './exercise-log-entry';
import { LOG_SELECT, toLog } from './me-progress';
import { CANCELLED_PLANS_JOIN_SQL, CANCELLED_PLANS_SQL } from './cancelled-plan-sets';
import { PRIVATE_EVENT_CODE, memberCanSeeOccurrenceSql, privateOccurrenceSql } from '../domain/privateEventVisibility';
import { isFamilyViewer, parseViewerInput } from '../domain/familyViewer';
import { setFamilyViewer } from './family-viewer';
import { billingEventReadSql, familyViewOwnerId, memberFinancialReadScope, memberMayAddPlansAndProducts, refuseUnlessMayAdd, paymentsSubjectOrRefuse, type ScopeSql } from './family-add-rights';
import { recordedPayerSql } from './payer-resolution';
import { resolvePayerFor } from './payer-resolution';
import { recordPaymentAttempt } from './payment-attempt';
import { parseNutritionPlanDate, planEffectiveOnSql } from '../domain/nutritionPlanDates';
import { resolveRequestActor } from '../domain/auditActor';
import { recordAudit } from '../infra/audit';
import { MARK_CLERK_NAME_SYNC_PENDING_SQL, reconcileMemberClerkName } from '../infra/clerk-name-sync';
import { ownMemberView } from '../domain/personalDataFields';
import { missingMemberProfileFields, parseMemberProfileCompletion, MEMBER_PHONE_MAX_LENGTH } from '../domain/memberProfileCompletion';
import { maskDocumentId } from '../domain/documentId';
import { CartCheckoutRefused as HandOffRefused, payHandedOffPurchase, retryPurchaseCheckout } from './cart-checkout';
import { savedMethodChoiceOfCaller, savedMethodView } from './saved-method-payment';
import { ANCHOR_PLAN_SNAPSHOT_VALUE_SQL, OWNED_ASSIGNMENTS_FROM_SQL, OWNED_ASSIGNMENT_IS_CURRENT_SQL, OWNED_ASSIGNMENT_ROWS_SQL, assignmentOfLegacyIdSql, assignmentCoversMemberSql, entitlingAssignmentSql, productSetOfLegacyAssignmentSql } from '../domain/planAssignments';
import { promotionHolderSql } from './plan-snapshot-lines';
import { localizeSnapshotPlanNames } from './plan-snapshot-names';
import { resolveMemberProfessionalServices } from '../domain/memberProfessionalServices';
import { payerCheckoutUrl } from './checkout-url';
import { eventPaymentSql } from '../domain/memberEventPayment';
import { loadDerivedBilling, withDerivedBilling } from './derived-billing';
import { commitCharge, createProductSetCheckout } from './product-set-checkout';
import { openInitialEventForAssignment } from './product-set-bridge';
import { memberInviteTarget } from '../domain/memberInviteTarget';
import crypto from 'crypto';
import {
  PAST_EVENT_SQL,
  PAST_PAYMENTS_ORDER_SQL,
  encodePastPaymentsCursor,
  parsePastPaymentsQuery,
  pastPaymentsConditions,
} from '../domain/pastPaymentsQuery';
import { Router, Request, Response, NextFunction } from 'express';
import {
  ACCOUNT_LINK_PARAM, ACCOUNT_LINK_REFUSAL_STATUS, parseAccountLinkToken, verifiedEmailsOf,
  type AccountLinkRefusal,
} from '../domain/memberAccountLink';
import { redeemAccountLink } from './member-account-links';
import rateLimit from 'express-rate-limit';
import { DateTime } from 'luxon';
import { createClerkClient } from '@clerk/backend';
import { parseBlockLogResult } from '../domain/blockResultUnits';
import { anyPlanInWeek, calendarMonthRange, gymToday, parseBlockLevelInput, trainingProgress, trainingWeekStart, ROLLING_WEEK_DAYS } from '../domain/workoutProgress';
import { applySelections, assertNumberedWorkoutSelectedTx, loadWorkoutSelections, numberedWorkoutsView, type PlannedWorkout } from './me-workout-selections';
import { canCompleteOn, inWindow, isMealScheduledOn, nutritionProgress, type PlanRequirements } from '../domain/nutritionProgress';
import { planMeals, planWindows } from './nutrition-plan-history';
import { db } from '../infra/db';
import { isUnreadable, protectedColumns, readPerson, setProtectedSql } from '../infra/personal-data';
import type { Tx } from '../infra/db';
import { getTenantContext, requireRole, TenantContext } from '../infra/tenantContext';
import { getCenterContext } from '../infra/centerContext';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { bookMemberOnSession, cancelBooking } from './bookings';
import { loadMemberEventServices } from './service-capacity';
import {
  memberCancellation,
  professionalServiceLinkedSql,
  secondsSinceBookedSql,
  secondsUntilStartSql,
  withoutCancellationTiming,
} from './booking-cancellation';
import { CANCELLATION_GRACE_HOURS, CANCELLATION_NOTICE_HOURS } from '../domain/bookingCancellation';
import { validateRequest as validateSharedRequest } from './shared-training-requests';
import { planTreeSelect } from './training-plans';
import { localizeWorkoutsForMember } from '../domain/workoutTranslations';
import { localizeTrainingPlanForMember } from '../domain/trainingPlanTranslations';
import { localizeMemberNutritionPlanForMember, memberNutritionPlanTextColumns } from '../domain/memberNutritionPlanTranslations';
import { imageSexForGender } from '../domain/effectiveExerciseImage';
import { sendNotification } from '../infra/notifications';
import { newBookingGroupId, parseParticipantIds } from '../domain/duoBooking';
import { createSoloFamily } from './family-membership';
import { cancelGroupPartners, cancelPartnerBookings, membersShareCoverage } from './duo-booking';
import { FAMILY_GROUP_MESSAGES, isFamilyGroupService, judgeFamilyParticipants, parseBookerAttends } from '../domain/familyGroupBooking';
import { loadServiceCapacityViews } from './service-capacity';
import { isAnyServiceFull } from '../domain/serviceCapacity';
import { planDescriptionSql, planNameSql } from '../domain/planDisplayName';
import { ACTIVE_REMINDER_ONLY_SQL } from '../domain/bookingReminders';
import { notificationCategory } from '../domain/notificationCategory';
import { ALERT_WINDOW_SQL } from '../domain/memberAlertWindow';
import { payloadSenderStaffId } from '../domain/staffCommunication';
import { loadSenderImages, type AlertSender } from './communication-sender';
import { getPaymentProvider } from '../payments';
import { toMinorUnits } from '../payments/money';
import { receiptPdf } from './receipt-documents';
import { refundReceiptPdf } from './refund-receipts';
import { loadMemberPaymentDocuments, ownEventOfDocument } from './member-payment-documents';
import { readInvoiceDocument } from './billing-document-store';
import { localizedNameExpr, loadQualitiesMap } from '../domain/nutritionLibrary';
import { localizedDescriptionSql } from '../domain/nutritionDescriptionTranslations';
import { localizedExerciseNameExpr } from '../domain/exerciseTranslations';
import { getRequestLocale } from '../infra/locale';
import { localizedTranslationSql } from './product-translations';
import { attachProductTranslations } from './product-translations';
import { newMemberPreferredLocale, parseMemberPreferredLocaleInput, toMemberPreferredLocale } from '../domain/memberPreferredLocale';
import { parseDeviceRegistration } from '../domain/deviceTokens';
import { requestAppGymId } from '../infra/mobile-app-gym';
import { themeLogoUrl } from '../domain/themeLogo';
import { themeLogoSymbolUrl } from '../domain/themeLogoSymbol';
import { memberImageUrls, type MemberImageRow } from '../domain/themeMemberImages';
import { loadMemberImagesByTheme } from './theme-member-images';
import { ASSIGNMENT_AUTO_RENEW, ASSIGNMENT_ENDS_AFTER_CYCLE, ASSIGNMENT_CADENCE, loadPlanBenefitsForSimulation } from './assigned-plan-snapshot';
import { ASSIGNMENT_CONFIG_JOIN, assignmentConfig } from './assignment-config';
import { LIFECYCLE_STATUS_SQL, loadPromotionApplications, regularMembershipFee } from './user-memberships';
import { currentCycleDate, currentMembershipFee } from './membership-fee-pricing';
import {
  MEMBER_CURRENT_ASSIGNMENT_FILTER,
  MEMBER_CURRENT_ASSIGNMENT_ORDER,
  memberBillingEventForecast,
} from './me-billing-forecast';
import { AssigneeRefused, loadEligibleAssignees } from './product-assignee';
import {
  PurchaseRefused,
  memberProductCatalogue,
  memberProductServiceFilters,
  startProductPurchase,
  PromotionRefused,
  PricingRefused,
  loadOwnPurchases,
  loadPastOwnPurchases,
  reissuePurchaseCheckout,
} from './me-products';
import { memberServiceBalances } from './me-professional-services';
import { pricingRefusalResponse } from '../domain/productPurchasePricing';
import { purchaseBlockResponse } from '../domain/memberProductPurchase';
import { parseProfessionalServiceFilter } from '../domain/memberProductCatalogue';
import {
  MEMBER_PLAN_HISTORY_LIMIT,
  splitMemberPlanHistory,
  withCancelledPlanSets,
  toMemberPastPlan,
} from '../domain/memberPlanHistory';
import { attachPastPlanDetails } from './me-past-plan-details';
import { paymentCoverage, refundCoverage, scheduledExecutionDate } from '../domain/memberPaymentView';
import { shownBillingEventStatus } from '../domain/billingEventPersistedStatus';
import { loadRefundSummaries } from './billing-event-refund-state';
import { resolveMembershipFee } from '../domain/billingSimulation';
import { toPersonalFeeBenefit } from '../domain/personalFeeBenefit';
import { toPlanDuration, toPlanDurationCadence } from '../domain/planDuration';
import { CARD_UPDATE_SOURCE } from '../domain/storedCards';
import { assignableTrainersSql } from '../domain/trainerAssignment';
import { memberTrainerNameSql } from '../domain/memberTrainerName';
import {
  createCardUpdateRequest,
  loadCardRemovalBlock,
  loadLatestCardUpdate,
  loadStoredCard,
  resolveCardUpdateMembership,
} from './card-updates';
import type { ProductBenefitCategory } from '../domain/productClassification';
import { NUTRITION_GOAL_IMAGE_JOIN_SQL } from './nutrition-goal-illustration';
import { memberLocationOptions, memberLocationScope } from './plan-center-access';
import { locationFilterSql } from '../domain/memberLocationScope';
import { gymDefaultMemberLocale } from './gym-localization';
import { checkoutStartsRecurringSequence } from './checkout-tokenisation';

const clerkClient = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });

export type UpcomingPayment = { date: string; amount: string; status: 'scheduled' };

// mysql2 may return DATE columns as Date objects rather than strings depending
// on the connection's timezone config (same note as user-memberships.ts) — the
// Membership Fee resolver compares dates as strings.
function toDateOnly(v: unknown): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

/**
 * The Member's next two scheduled charges.
 *
 * #635 stage 12 — `priceOn` prices each date instead of repeating one stored
 * number: an applied Promotion's Membership Fee Benefit ends with the Promotion's
 * own Free/Paid/Bonus timeline, so the second of two upcoming payments can
 * legitimately cost more than the first, and a cycle the contract waives costs
 * nothing. Until stage 15 the page repeated `final_price` for every future date,
 * which is exactly the disagreement between what a Member is shown and what the
 * nightly run resolves. That column is gone, so pricing each date is now the only
 * way to answer at all — hence `priceOn` is required rather than a refinement of
 * a stored amount.
 */
export function computeUpcomingPayments(
  nextBillingDate: Date | string | null,
  billingInterval: number | null,
  billingUnit: 'day' | 'week' | 'month' | 'year' | null,
  priceOn: ((date: string) => number) | null,
): UpcomingPayment[] {
  if (!nextBillingDate || !billingInterval || !billingUnit || !priceOn) return [];
  const dateStr = nextBillingDate instanceof Date
    ? nextBillingDate.toISOString().slice(0, 10)
    : String(nextBillingDate).slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  const payments: UpcomingPayment[] = [];
  // Advance from next_billing_date until we reach a future date (safety cap: 5000 iterations)
  let cursor = dateStr;
  let iterations = 0;
  while (cursor < today && iterations++ < 5000) {
    cursor = advanceDate(cursor, billingInterval, billingUnit);
  }
  // Collect the next 2 upcoming payments
  while (payments.length < 2) {
    payments.push({
      date: cursor,
      amount: priceOn(cursor).toFixed(2),
      status: 'scheduled',
    });
    cursor = advanceDate(cursor, billingInterval, billingUnit);
  }
  return payments;
}

export function advanceDate(date: string, interval: number, unit: 'day' | 'week' | 'month' | 'year'): string {
  const d = new Date(date + 'T00:00:00Z');
  if (unit === 'day') d.setUTCDate(d.getUTCDate() + interval);
  else if (unit === 'week') d.setUTCDate(d.getUTCDate() + interval * 7);
  else if (unit === 'month') d.setUTCMonth(d.getUTCMonth() + interval);
  else d.setUTCFullYear(d.getUTCFullYear() + interval);
  return d.toISOString().slice(0, 10);
}

export type CalendarEventLifecycleStatus = 'scheduled' | 'running' | 'completed' | 'cancelled';
export type CalendarEventOccupancyStatus = 'available' | 'few_spots_left' | 'full' | 'unavailable';

/**
 * #503 stage 5: the calendar event's own lifecycle, independent of the
 * caller's booking status. `running` is derived live from start/end
 * timestamps rather than stored, so it never needs a manual staff update.
 */
export function computeCalendarEventStatus(
  dbStatus: string,
  startsAt: Date | string,
  endsAt: Date | string,
  now: Date = new Date(),
): CalendarEventLifecycleStatus {
  if (dbStatus === 'cancelled') return 'cancelled';
  if (dbStatus === 'completed') return 'completed';
  const starts = new Date(startsAt);
  const ends = new Date(endsAt);
  if (now >= starts && now < ends) return 'running';
  return 'scheduled';
}

/**
 * #503 stage 5: capacity/booking availability, independent of the calendar
 * event's own lifecycle status and of any one member's booking state.
 * `dbStatus` gates on the same condition bookMemberOnSession enforces
 * (only `scheduled` rows accept new bookings) so this never reports a
 * bookable state the booking endpoint would actually reject.
 *
 * #4494: an occurrence offering Professional Services is `full` as soon as any
 * offered service is at its own capacity (`isAnyServiceFull()`), the rule the
 * Admin Calendar's Full badge follows too.
 */
export function computeOccupancyStatus(
  dbStatus: string,
  accessLocked: boolean,
  bookedCount: number,
  capacity: number,
  services: Array<{ capacity: number; occupied: number }> = [],
): CalendarEventOccupancyStatus {
  if (accessLocked || dbStatus !== 'scheduled') return 'unavailable';
  if (isAnyServiceFull(services)) return 'full';
  const remaining = capacity - bookedCount;
  if (remaining <= 0) return 'full';
  const fewSpotsThreshold = Math.max(1, Math.floor(capacity * 0.2));
  if (remaining <= fewSpotsThreshold) return 'few_spots_left';
  return 'available';
}

// #3728 — the My Products Payments section's own global flag (a child of
// `member_web.my_membership`, so the page flag still applies through it).
const MY_PRODUCTS_PAYMENTS_FLAG = 'member_web.my_membership.payments';

// #3859: what each refusal of a Clerk account link tells the person opening it.
const ACCOUNT_LINK_REFUSAL_MESSAGES: Record<AccountLinkRefusal | 'clerk_account_linked_elsewhere', string> = {
  account_link_invalid: 'This account link is not valid.',
  account_link_expired: 'This account link has expired. Ask the gym for a new one.',
  account_link_superseded: 'A newer account link was created. Use the latest link the gym sent you.',
  account_link_used: 'This account link has already been used.',
  account_link_email_changed: 'The member email changed after this link was created. Ask the gym for a new one.',
  account_link_member_unavailable: 'This member is already linked to another account.',
  account_link_mismatch: 'The account you are signed in with does not have this member email verified.',
  clerk_account_linked_elsewhere: 'The account you are signed in with is already linked to another member.',
};

export const meRouter = Router();

/**
 * #4062: an Activity's Name or Description, and a Calendar Event's own
 * Description, in the member's language (else the base text) — the Members App
 * reads them under the fields' own names.
 */
const activityText = (req: Request, column: 'name' | 'description', alias = 'at') =>
  localizedTranslationSql('activity', column, `${alias}.id`, getRequestLocale(req), `${alias}.${column}`);
const eventDescription = (req: Request, alias = 'ce') =>
  localizedTranslationSql('calendar_event', 'description', `${alias}.id`, getRequestLocale(req), `${alias}.description`);
/**
 * #4496: the name a member is shown for an occurrence. An ad-hoc event (no
 * Activity Type) is named by its own title, in the member's language; an
 * Activity occurrence keeps its Activity's name, as before.
 */
const occurrenceName = (req: Request, ce = 'ce', at = 'at') =>
  `(CASE WHEN ${ce}.activity_type_id IS NULL
         THEN ${localizedTranslationSql('calendar_event', 'name', `${ce}.id`, getRequestLocale(req), `${ce}.title`)}
         ELSE ${activityText(req, 'name', at)} END)`;
/** #4496: an ad-hoc event's own description; an Activity occurrence keeps its Activity's. */
const occurrenceDescription = (req: Request, ce = 'ce', at = 'at') =>
  `(CASE WHEN ${ce}.activity_type_id IS NULL THEN ${eventDescription(req, ce)} ELSE ${activityText(req, 'description', at)} END)`;

// Called once on first sign-in: links Clerk user to members row and creates gym_memberships entry.
// Does NOT use tenantContext — the membership row doesn't exist yet.
export const meLinkRouter = Router();

// #68: resolves the gym + theme for the caller without requiring x-gym-id.
// Used by the member app on first load to bootstrap gymId and apply theming.
export const meGymRouter = Router();

// #341: returns all gyms accessible to the caller, sorted alphabetically.
// Members see only their own gyms; superadmins see all active gyms.
// Mounted without tenantContext (gymId not yet known).
export const meGymsRouter = Router();

const GYM_THEME_SELECT = `
  g.id, g.name,
  t.id AS theme_id_val, t.name AS theme_name, t.status AS theme_status,
  t.logo_mime AS theme_logo_mime, t.logo_updated_at AS theme_logo_updated_at,
  t.logo_object_key AS theme_logo_object_key,
  t.logo_symbol_object_key AS theme_logo_symbol_object_key, t.modified_at AS theme_modified_at,
  t.logo_contains_gym_name AS theme_logo_contains_gym_name,
  t.tokens AS theme_tokens,
  g.members_app_features, g.terms_conditions_url
`;

function mapGymRow(row: any, memberImages: Map<string, MemberImageRow[]> = new Map()) {
  const theme = row.theme_id_val ? {
    id: row.theme_id_val,
    name: row.theme_name,
    status: row.theme_status,
    has_logo: !!row.theme_logo_mime,
    logo_updated_at: row.theme_logo_updated_at,
    // #713: set when the logo lives in the gym's R2 folder; null for a
    // blob-backed one, which `GET /themes/:id/logo` still serves.
    logo_url: themeLogoUrl({ logo_object_key: row.theme_logo_object_key, logo_updated_at: row.theme_logo_updated_at }),
    logo_symbol_url: themeLogoSymbolUrl({ logo_symbol_object_key: row.theme_logo_symbol_object_key, modified_at: row.theme_modified_at }),
    logo_contains_gym_name: !!row.theme_logo_contains_gym_name,
    // #725: the six Members App backgrounds, resolved to URLs here so the
    // Members App consumes URLs only — it never sees a storage path, a theme
    // id or an object key, and resolves no fallback of its own. A `null` slot
    // means "use the theme background colour", and that is the whole rule.
    members_images: memberImageUrls(memberImages.get(row.theme_id_val) ?? []),
    tokens: typeof row.theme_tokens === 'string' ? JSON.parse(row.theme_tokens) : (row.theme_tokens ?? null),
  } : null;
  // #4053: the gym's Members App feature toggles, every key resolved (its stored
  // value, else its default) — gym-level, so independent of the theme above.
  // #4192: the gym's Terms & Conditions URL, which the Members App's payment
  // consent links to (#4191); null while the gym has none on file.
  return {
    id: row.id,
    name: row.name,
    theme,
    members_app_features: resolvedMembersAppFeatures(row.members_app_features),
    terms_conditions_url: storedTermsConditionsUrl(row.terms_conditions_url),
  };
}

/** The Members image rows for the themes these gym rows resolved to (#725). */
async function memberImagesForGymRows(rows: any[]): Promise<Map<string, MemberImageRow[]>> {
  const gymIds = [...new Set(rows.map((r) => r.id).filter(Boolean))];
  const themeIds = [...new Set(rows.map((r) => r.theme_id_val).filter(Boolean))];
  return loadMemberImagesByTheme(gymIds, themeIds);
}

meGymRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  const callerUserId = req.auth?.userId;
  if (!callerUserId) return res.status(401).json({ error: 'Unauthorized' });

  const impersonateAs = req.headers['x-impersonate-as'] as string | undefined;
  const isMemberImpersonation = !!impersonateAs && impersonateAs.startsWith('member:');
  const isStaffImpersonation = !!impersonateAs && !isMemberImpersonation && impersonateAs !== callerUserId;

  // Verify caller is superadmin before honoring impersonation header
  let isSuperadmin = false;
  if (impersonateAs && impersonateAs !== callerUserId) {
    try {
      const caller = await clerkClient.users.getUser(callerUserId);
      isSuperadmin = (caller.publicMetadata as any)?.platform_role === 'superadmin';
    } catch { /* proceed with caller's own gym */ }
  }

  try {
    let rows: any[];

    if (isSuperadmin && isMemberImpersonation) {
      // Member impersonation: look up directly by members.id (no gym_memberships join needed)
      const memberId = Number(impersonateAs!.slice(7));
      ({ rows } = await db.query(
        `SELECT g.id, g.name,
                t.id AS theme_id_val, t.name AS theme_name, t.status AS theme_status,
                t.logo_mime AS theme_logo_mime, t.logo_updated_at AS theme_logo_updated_at,
                t.logo_object_key AS theme_logo_object_key,
  t.logo_symbol_object_key AS theme_logo_symbol_object_key, t.modified_at AS theme_modified_at,
                t.logo_contains_gym_name AS theme_logo_contains_gym_name,
                t.tokens AS theme_tokens,
                g.members_app_features, g.terms_conditions_url
         FROM members m
         JOIN gyms g ON g.id = m.gym_id
         LEFT JOIN themes t ON t.id = g.theme_id AND t.deleted_at IS NULL
         WHERE m.id = ? AND m.deleted_at IS NULL
         LIMIT 1`,
        [memberId],
      ));
    } else if (isSuperadmin && isStaffImpersonation) {
      // Staff impersonation: staff may not have a members row, so start from gym_memberships.
      // Prefer the gym from x-gym-id if present (set by the frontend after impersonation starts).
      const gymId = req.headers['x-gym-id'] as string | undefined;
      ({ rows } = await db.query(
        `SELECT g.id, g.name,
                t.id AS theme_id_val, t.name AS theme_name, t.status AS theme_status,
                t.logo_mime AS theme_logo_mime, t.logo_updated_at AS theme_logo_updated_at,
                t.logo_object_key AS theme_logo_object_key,
  t.logo_symbol_object_key AS theme_logo_symbol_object_key, t.modified_at AS theme_modified_at,
                t.logo_contains_gym_name AS theme_logo_contains_gym_name,
                t.tokens AS theme_tokens,
                g.members_app_features, g.terms_conditions_url
         FROM gym_memberships gm
         JOIN gyms g ON g.id = gm.gym_id
         LEFT JOIN themes t ON t.id = g.theme_id AND t.deleted_at IS NULL
         WHERE gm.user_id = ? AND gm.status = 'active'
           ${gymId ? 'AND gm.gym_id = ?' : ''}
         LIMIT 1`,
        gymId ? [impersonateAs, gymId] : [impersonateAs],
      ));
    } else {
      // Normal (non-impersonation): look up by clerk_user_id via members table
      ({ rows } = await db.query(
        `SELECT g.id, g.name,
                t.id AS theme_id_val, t.name AS theme_name, t.status AS theme_status,
                t.logo_mime AS theme_logo_mime, t.logo_updated_at AS theme_logo_updated_at,
                t.logo_object_key AS theme_logo_object_key,
  t.logo_symbol_object_key AS theme_logo_symbol_object_key, t.modified_at AS theme_modified_at,
                t.logo_contains_gym_name AS theme_logo_contains_gym_name,
                t.tokens AS theme_tokens,
                g.members_app_features, g.terms_conditions_url
         FROM members m
         JOIN gym_memberships gm ON gm.gym_id = m.gym_id AND gm.user_id = m.clerk_user_id
         JOIN gyms g ON g.id = m.gym_id
         LEFT JOIN themes t ON t.id = g.theme_id AND t.deleted_at IS NULL
         WHERE m.clerk_user_id = ? AND m.deleted_at IS NULL
         LIMIT 1`,
        [callerUserId],
      ));
    }

    if (rows.length === 0) return res.status(404).json({ error: 'No gym found for this user' });
    res.json(mapGymRow(rows[0], await memberImagesForGymRows(rows.slice(0, 1))));
  } catch (err) { next(err); }
});

meGymsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  const callerUserId = req.auth?.userId;
  if (!callerUserId) return res.status(401).json({ error: 'Unauthorized' });

  const impersonateAs = req.headers['x-impersonate-as'] as string | undefined;
  const isMemberImpersonation = !!impersonateAs && impersonateAs.startsWith('member:');
  const isStaffImpersonation = !!impersonateAs && !isMemberImpersonation && impersonateAs !== callerUserId;

  let isSuperadmin = false;
  let callerMeta: any = null;
  if (impersonateAs && impersonateAs !== callerUserId) {
    try {
      const caller = await clerkClient.users.getUser(callerUserId);
      callerMeta = caller.publicMetadata;
      isSuperadmin = (callerMeta as any)?.platform_role === 'superadmin';
    } catch {}
  } else {
    try {
      const caller = await clerkClient.users.getUser(callerUserId);
      isSuperadmin = (caller.publicMetadata as any)?.platform_role === 'superadmin';
    } catch {}
  }

  try {
    let rows: any[];

    if (isSuperadmin && isMemberImpersonation) {
      const memberId = Number(impersonateAs!.slice(7));
      ({ rows } = await db.query(
        `SELECT ${GYM_THEME_SELECT}
         FROM members m
         JOIN gyms g ON g.id = m.gym_id
         LEFT JOIN themes t ON t.id = g.theme_id AND t.deleted_at IS NULL
         WHERE m.id = ? AND m.deleted_at IS NULL
         ORDER BY g.name ASC`,
        [memberId],
      ));
    } else if (isSuperadmin && isStaffImpersonation) {
      ({ rows } = await db.query(
        `SELECT ${GYM_THEME_SELECT}
         FROM gym_memberships gm
         JOIN gyms g ON g.id = gm.gym_id
         LEFT JOIN themes t ON t.id = g.theme_id AND t.deleted_at IS NULL
         WHERE gm.user_id = ? AND gm.status = 'active' AND g.deleted_at IS NULL
         ORDER BY g.name ASC`,
        [impersonateAs],
      ));
    } else if (isSuperadmin) {
      ({ rows } = await db.query(
        `SELECT ${GYM_THEME_SELECT}
         FROM gyms g
         LEFT JOIN themes t ON t.id = g.theme_id AND t.deleted_at IS NULL
         WHERE g.deleted_at IS NULL
         ORDER BY g.name ASC`,
      ));
    } else {
      ({ rows } = await db.query(
        `SELECT ${GYM_THEME_SELECT}
         FROM gym_memberships gm
         JOIN gyms g ON g.id = gm.gym_id
         LEFT JOIN themes t ON t.id = g.theme_id AND t.deleted_at IS NULL
         WHERE gm.user_id = ? AND gm.status = 'active' AND g.deleted_at IS NULL
         ORDER BY g.name ASC`,
        [callerUserId],
      ));
    }

    // #4629: a gym's own app lists that gym and no other (tenantContext refuses
    // the rest); a person who is not in it gets an empty list, which the
    // Members App reads as "not a member of this app's gym".
    const appGymId = await requestAppGymId(req);
    if (appGymId) rows = rows.filter((row) => row.id === appGymId);

    const memberImages = await memberImagesForGymRows(rows);
    res.json(rows.map((row) => mapGymRow(row, memberImages)));
  } catch (err) { next(err); }
});

// #599: first sign-in of a website self-registration. #757: the member joins
// the gym with no member_centers row — registration never picks a center (a
// center_id in older invitations' metadata is ignored). In a gym with one
// active center centerContext falls back to it; otherwise staff assign one.
// Returns null when the email or Clerk account is already on a member record
// (both are unique).
async function createSelfRegisteredMember(
  gymId: string,
  userId: string,
  email: string,
  signup: { name?: string; locale?: string },
  clerkUser: { firstName?: string | null; lastName?: string | null },
): Promise<Record<string, unknown> | null> {
  // #4451: the website's own name, split by the migration rule; else Clerk's own
  // First and Last Name as they are; else the email as a First Name.
  const parts: MemberName = signup.name?.trim()
    ? splitMemberName(signup.name)
    : clerkUser.firstName?.trim()
      ? { first_name: clerkUser.firstName.trim(), last_name: clerkUser.lastName?.trim() ?? '' }
      : splitMemberName(email);
  const firstName = parts.first_name.slice(0, MEMBER_NAME_MAX_LENGTH);
  const nameColumns = memberNameColumns({
    first_name: firstName,
    last_name: parts.last_name.slice(0, Math.max(0, MEMBER_NAME_MAX_LENGTH - firstName.length - 1)),
  });
  const name = nameColumns.name;
  // An unsupported or malformed `locale` in the metadata names no language (it is
  // server-set, so it is never a client's 400 to answer).
  const named = newMemberPreferredLocale({ preferred_locale: signup.locale }, null);
  const language = named.locale ?? (await gymDefaultMemberLocale(db, gymId));

  try {
    const insertId = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        // #1182: a self-registration is the new member's own act, so the
        // creator recorded is their own name.
        // #4218: the language the website registration named explicitly, else the
        // gym's Default Language (NULL when the gym configured none).
        // #4451 stage 3: linked at birth, so its First / Last Name is owed to Clerk.
        `INSERT INTO members (name, first_name, last_name, email, gym_id, clerk_user_id, enrolled_at, created_by, preferred_locale,
                              clerk_name_sync_pending)
         VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?, 1)`,
        [name, nameColumns.first_name, nameColumns.last_name, email, gymId, userId, name, language],
      );
      // #2670: every Member belongs to a Family — a new one owns a family of their own.
      await createSoloFamily(tx, gymId, insertId, name, name);
      await tx.query(
        `INSERT IGNORE INTO gym_memberships (user_id, gym_id, role) VALUES (?, ?, 'member')`,
        [userId, gymId],
      );
      return insertId;
    });
    await reconcileMemberClerkName(gymId, insertId);
    const { rows } = await db.query('SELECT * FROM members WHERE id = ? AND gym_id = ?', [insertId, gymId]);
    return readPerson('member', rows[0]);
  } catch (err: any) {
    if (err.code === 'ER_DUP_ENTRY') return null;
    throw err;
  }
}

// #3859: a Clerk account link staff created for a Member whose email already has a
// Clerk account. It names its Member, and links only when this signed-in account
// holds the Member's current email as a verified address (never by email match
// alone, never by possession of the URL). Every check here is the server's own:
// the request only selects this flow, it authorizes nothing.
async function linkThroughAccountLink(
  res: Response,
  gymId: string,
  userId: string,
  rawToken: unknown,
  verifiedEmails: string[],
) {
  const token = parseAccountLinkToken(rawToken);
  if (!token) return res.status(404).json({ code: 'account_link_invalid', error: 'This account link is not valid.' });
  const result = await redeemAccountLink(gymId, token, userId, verifiedEmails);
  if (!result.ok) {
    const status = result.refusal === 'clerk_account_linked_elsewhere' ? 409 : ACCOUNT_LINK_REFUSAL_STATUS[result.refusal];
    return res.status(status).json({ code: result.refusal, error: ACCOUNT_LINK_REFUSAL_MESSAGES[result.refusal] });
  }
  // #4451 stage 3: a fresh link owes the Clerk user the Member's First / Last Name.
  await reconcileMemberClerkName(gymId, result.memberId);
  const { rows: linked } = await db.query('SELECT * FROM members WHERE id = ? AND gym_id = ?', [result.memberId, gymId]);
  return res.json(ownMemberView({ ...readPerson('member', linked[0]), already_linked: result.already_linked }));
}

// #3859: redeeming a Clerk account link is a route of its own, so no request field
// decides which checks a sign-in is held to.
meLinkRouter.post('/account-link', async (req: Request, res: Response, next: NextFunction) => {
  const userId = req.auth?.userId;
  const gymId = req.headers['x-gym-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  if (!gymId) return res.status(400).json({ error: 'x-gym-id header is required' });

  try {
    const clerkUser = await clerkClient.users.getUser(userId);
    return await linkThroughAccountLink(res, gymId, userId, req.body?.[ACCOUNT_LINK_PARAM], verifiedEmailsOf(clerkUser));
  } catch (err) { next(err); }
});

meLinkRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  const userId = req.auth?.userId;
  const gymId = req.headers['x-gym-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  if (!gymId) return res.status(400).json({ error: 'x-gym-id header is required' });

  try {
    const clerkUser = await clerkClient.users.getUser(userId);

    if (!clerkUser.emailAddresses[0]?.emailAddress) return res.status(400).json({ error: 'No email on Clerk account' });
    // Only an address the account has verified says who is signing in. An account with
    // none is linked only by the invitation's own member id, below.
    const email: string | undefined = verifiedEmailsOf(clerkUser)[0];

    // Find an unlinked member row matching this email in the gym
    // #1075: the invitation's own member id outranks the address (a Hide My Email
    // sign-in reports a relay address that matches nothing); the email is the fallback.
    const invitedMemberId = memberInviteTarget(clerkUser.publicMetadata, gymId);
    let memberRows: any[] = [];
    if (invitedMemberId) {
      ({ rows: memberRows } = await db.query(
        `SELECT * FROM members
         WHERE id = ? AND gym_id = ? AND clerk_user_id IS NULL AND deleted_at IS NULL`,
        [invitedMemberId, gymId],
      ));
    }
    if (!memberRows[0] && email) {
      ({ rows: memberRows } = await db.query(
        `SELECT * FROM members
         WHERE email = ? AND gym_id = ? AND clerk_user_id IS NULL AND deleted_at IS NULL`,
        [email, gymId],
      ));
    }
    // #599: no row yet is expected for a website self-registration — the
    // invitation carried `gym_signup`, which Clerk copied onto this user. It is
    // server-set metadata, so it proves our backend invited this email to this gym.
    const signup = (clerkUser.publicMetadata as any)?.gym_signup as
      { gym_id?: string; name?: string; locale?: string } | undefined;
    const isSelfRegistration = !memberRows[0] && !!email && signup?.gym_id === gymId;
    if (!memberRows[0] && !isSelfRegistration) {
      return res.status(404).json({ error: 'No pending invitation found for this email in this gym.' });
    }

    // A staff login of this gym may also be its Member (demo follow-up to #594): the
    // INSERT IGNORE below keeps the staff row, and tenantContext lets that account act
    // as the Member on the Members App's routes (`domain/membersAppRole.ts`).
    if (isSelfRegistration) {
      const created = await createSelfRegisteredMember(gymId, userId, email, signup!, clerkUser);
      if (!created) {
        // A retry after a successful link lands here: same account, same gym.
        const { rows: linked } = await db.query(
          'SELECT * FROM members WHERE clerk_user_id = ? AND gym_id = ? AND deleted_at IS NULL',
          [userId, gymId],
        );
        if (linked[0]) return res.json(ownMemberView(readPerson('member', linked[0])));
        return res.status(409).json({ error: 'A member with this email already exists.' });
      }
      // Best-effort: the metadata has done its job. A failure here is harmless —
      // the next /me/link finds the linked row, not the metadata.
      clerkClient.users.updateUserMetadata(userId, { publicMetadata: { gym_signup: null, lang: null } })
        .catch((err: any) => req.log.warn({ userId, message: err.message }, 'Failed to clear gym_signup metadata'));
      req.log.info({ gymId, memberId: created.id }, 'Website registration: member created on first sign-in');
      return res.status(201).json(ownMemberView(created));
    }
    const member = memberRows[0];

    // Link the Clerk user and create membership in a transaction
    await db.transaction(async (tx) => {
      await tx.query(
        // #4451 stage 3: the Member's First / Last Name is owed to the newly linked Clerk user.
        `UPDATE members SET clerk_user_id = ?, invitation_id = NULL, enrolled_at = COALESCE(enrolled_at, UTC_TIMESTAMP()),
                clerk_name_sync_pending = 1
          WHERE id = ? AND gym_id = ?`,
        [userId, member.id, gymId],
      );
      // INSERT IGNORE = the old ON CONFLICT DO NOTHING (row may exist from a retry)
      await tx.query(
        `INSERT IGNORE INTO gym_memberships (user_id, gym_id, role) VALUES (?, ?, 'member')`,
        [userId, gymId],
      );
    });

    // #4451 stage 3: the Clerk user takes the name staff gave the Member, as First / Last
    // Name. A Clerk failure does not fail the link: the row stays pending and is retried.
    await reconcileMemberClerkName(gymId, member.id);

    if (invitedMemberId) {
      clerkClient.users.updateUserMetadata(userId, { publicMetadata: { member_invite: null } })
        .catch((err: any) => req.log.warn({ userId, message: err.message }, 'Failed to clear member_invite metadata'));
    }
    res.json(ownMemberView({ ...readPerson('member', member), clerk_user_id: userId }));
  } catch (err) {
    next(err);
  }
});

/**
 * #1039: what a profile read reports. `preferred_locale` is narrowed through
 * `toMemberPreferredLocale()` rather than reported raw, so a locale that is no
 * longer configured reads as "no preference" instead of pointing the Members
 * App at a route segment it cannot render (see that module's note). The stored
 * column is untouched.
 */
function shapeMemberProfile<T extends { preferred_locale?: unknown; document_unreadable?: boolean }>(row: T) {
  // #4781: only what the Member may see — never the staff's notes on the record.
  return ownMemberView({
    ...row,
    preferred_locale: toMemberPreferredLocale(row.preferred_locale),
    // #4451 stage 4: the required personal fields the Member still has to fill in;
    // the Members App holds every page behind the completion form while it is non-empty.
    // #4784: a document number that cannot be read right now is held, not missing.
    profile_missing_fields: missingMemberProfileFields(row as Record<string, unknown>)
      .filter((field) => !(field === 'nif_nie_passport' && row.document_unreadable)),
  });
}

/**
 * The member's own profile as `GET /me/profile` answers it — the row, the plan
 * name, and `preferred_locale` narrowed to a locale this deployment configures.
 * One loader for the read, the `PATCH` and the image routes (#1375), so every
 * answer of "the member's profile" is one shape. `null` for a member outside
 * the gym or soft-deleted.
 */
export async function loadMemberProfile(gymId: string, memberId: number): Promise<Record<string, any> | null> {
  const row = await loadMemberRow(gymId, memberId);
  return row && shapeMemberProfile(row);
}

/** The whole stored row, for this server only: it is never an answer (#4781). */
async function loadMemberRow(gymId: string, memberId: number): Promise<(Record<string, any> & { document_unreadable: boolean }) | null> {
  const { rows } = await db.query(
    `SELECT m.*
     FROM members m
     WHERE m.gym_id = ? AND m.id = ? AND m.deleted_at IS NULL`,
    [gymId, memberId],
  );
  if (!rows[0]) return null;
  return { ...readPerson('member', rows[0]), document_unreadable: isUnreadable('member', rows[0], 'document') };
}

// #1246 stage 5: the gym's Time & Localization settings, read-only, so the
// Members App formats dates and amounts by the same conventions as the staff.
meRouter.get('/localization', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query(
      'SELECT time_zone, first_day_of_week, currency, date_format, time_format, number_format FROM gyms WHERE id = ?',
      [gymId],
    );
    res.json(rows[0] ?? null);
  } catch (err) {
    next(err);
  }
});

meRouter.get('/profile', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const row = await loadMemberRow(gymId, memberId);
    if (!row) return res.status(404).json({ error: 'Member not found' });
    // #4451 stage 3: retry a Clerk name sync that failed, without holding up the read
    // (it never throws, and does nothing unless the row is pending).
    if (row.clerk_name_sync_pending) void reconcileMemberClerkName(gymId, memberId);
    res.json(shapeMemberProfile(row));
  } catch (err) {
    next(err);
  }
});

meRouter.patch('/profile', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { phone } = req.body as { phone?: string };
  // #4451 stage 4: Phone is a required profile field — a Member can change it but
  // never clear it. Absent keeps what is stored.
  if (phone !== undefined && (typeof phone !== 'string' || phone.trim().length === 0)) {
    return res.status(400).json({ error: 'phone is required', code: 'missing', fields: ['phone'] });
  }
  if (typeof phone === 'string' && phone.trim().length > MEMBER_PHONE_MAX_LENGTH) {
    return res.status(400).json({ error: `phone must be at most ${MEMBER_PHONE_MAX_LENGTH} characters`, code: 'invalid', fields: ['phone'] });
  }
  // #1039: the member's own default language. `parseMemberPreferredLocaleInput()`
  // is the only place the value is judged (and the only place that knows which
  // locales exist), so an unsupported tag is a 400 here rather than a coerced
  // `en` the member never asked for.
  const localeInput = parseMemberPreferredLocaleInput(req.body);
  if (localeInput.error) return res.status(400).json({ error: localeInput.error });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rowCount } = await db.query(
      // `preferred_locale` is written keyed on whether the request *supplied*
      // the field, never with a `COALESCE` on the value: NULL is a legitimate
      // value here ("no preference", follow the application default), so
      // `COALESCE(?, preferred_locale)` would make clearing the selector
      // unpersistable — the one way a nullable column of this shape goes wrong
      // (CLAUDE.md, `products.mandatory`).
      `UPDATE members SET phone = COALESCE(?, phone),
              preferred_locale = IF(?, ?, preferred_locale),
              modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE gym_id = ? AND id = ? AND deleted_at IS NULL`,
      [
        typeof phone === 'string' ? phone.trim() : null,
        localeInput.keep ? 0 : 1,
        localeInput.locale ?? null,
        resolveRequestActor(ctx),
        gymId,
        memberId,
      ],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Member not found' });
    res.json(await loadMemberProfile(gymId, memberId));
  } catch (err) {
    next(err);
  }
});

/**
 * #4451 stage 4: the Member completes their own profile — First / Last Name,
 * Phone, NIF/NIE/Passport and Gender, plus the optional Emergency contact (#4710)
 * (`domain/memberProfileCompletion.ts` judges the body; Email is their Clerk
 * identity and Password is Clerk's, so neither is written here). The answer is
 * `GET /me/profile`'s shape, whose `profile_missing_fields` is then empty. A name
 * change reaches a linked Clerk user like every other name writer: marked pending
 * in the same statement, pushed after the commit, never failing the save.
 */
meRouter.put('/profile/completion', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const parsed = parseMemberProfileCompletion((req.body ?? {}) as Record<string, unknown>);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error, code: parsed.code, fields: parsed.fields });
  const { value } = parsed;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const previous = await loadMemberProfile(gymId, memberId);
    if (!previous) return res.status(404).json({ error: 'Member not found' });
    const nameColumns = memberNameColumns(value.name);
    const nameChanged = previous.name !== nameColumns.name
      || (previous.first_name ?? null) !== nameColumns.first_name
      || (previous.last_name ?? null) !== nameColumns.last_name;
    // #4784: a stored number that cannot be read is kept, and the rest of the profile is saved:
    // refusing here would lock the Member out of the app.
    const { rows: stored } = await db.query('SELECT nif_nie_passport FROM members WHERE gym_id = ? AND id = ?', [gymId, memberId]);
    const documentSet = setProtectedSql(protectedColumns(
      { kind: 'member', gymId, id: memberId }, { document: value.nif_nie_passport }, { stored: stored[0], keepUnreadable: true }));
    const { rowCount } = await db.query(
      `UPDATE members SET
          name = ?, first_name = ?, last_name = ?,
          ${nameChanged ? `${MARK_CLERK_NAME_SYNC_PENDING_SQL},` : ''}
          phone = ?, gender = ?,
          emergency_contact = IF(?, ?, emergency_contact),
          modified_at = UTC_TIMESTAMP(), modified_by = ?${documentSet.sql}
       WHERE gym_id = ? AND id = ? AND deleted_at IS NULL`,
      [
        nameColumns.name, nameColumns.first_name, nameColumns.last_name,
        value.phone, value.gender,
        value.emergency_contact !== undefined ? 1 : 0, value.emergency_contact ?? null,
        resolveRequestActor(ctx),
        ...documentSet.params,
        gymId, memberId,
      ],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Member not found' });
    await reconcileMemberClerkName(gymId, memberId);
    const profile = await loadMemberProfile(gymId, memberId);
    // #513: the document number never reaches audit_logs unmasked.
    const audited = (row: Record<string, any>) => ({
      name: row.name, first_name: row.first_name, last_name: row.last_name, phone: row.phone,
      nif_nie_passport: maskDocumentId(row.nif_nie_passport), gender: row.gender, emergency_contact: row.emergency_contact,
    });
    recordAudit(req, { action: 'update', entityType: 'member', entityId: memberId, previous: audited(previous), next: audited(profile ?? {}) });
    res.json(profile);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// #59: the centers this member is assigned to, so the member app can
// resolve a default and (if there's more than one) offer a switcher.
// #3926: the Calendar's and My Bookings' location filter — the locations the Member's
// current plans entitle them to, their own one marked, and the value it starts on.
meRouter.get('/locations', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    res.json(await memberLocationOptions(gymId, memberId));
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

meRouter.get('/centers', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(
      `SELECT c.id, c.name, mc.is_default
       FROM member_centers mc
       JOIN centers c ON c.id = mc.center_id
       WHERE mc.member_id = ? AND mc.deleted_at IS NULL AND c.deleted_at IS NULL
       ORDER BY mc.is_default DESC, c.name ASC`,
      [memberId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

meRouter.get('/bookings', requireRole('member'), requireFeatureEnabled('calendar.calendar'), requireFeatureEnabled('member_web.my_bookings'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { centerId, defaultCenterId } = getCenterContext(req);
    const where: string[] = ['ceb.gym_id = ?', 'ceb.member_id = ?'];
    const params: any[] = [gymId, memberId];
    if ((centerId ?? defaultCenterId) != null) {
      // See the matching comment in GET /me/schedule (#478): a NULL center_id
      // occurrence isn't tied to a specific center and must stay visible.
      where.push('(ce.center_id IS NULL OR ce.center_id = ?)');
      params.push(centerId ?? defaultCenterId);
    }
    const { rows } = await db.query(
      `SELECT ceb.id, ceb.status, ceb.waitlist_position, ceb.booked_at AS booked_on, ceb.cancelled_at,
              ceb.calendar_event_id AS class_session_id, ceb.professional_service_id AS my_professional_service_id,
              ce.starts_at, ce.ends_at, ce.status AS session_status,
              ${occurrenceName(req)} AS class_name, ${occurrenceDescription(req)} AS description,
              ${secondsUntilStartSql('ce')} AS seconds_until_start,
              ${secondsSinceBookedSql('ceb')} AS seconds_since_booked,
              ${professionalServiceLinkedSql('ce')} AS professional_service
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
       -- #4496: a booking of an ad-hoc Professional Services event is listed too.
       LEFT JOIN activity_types at ON at.id = ce.activity_type_id
       WHERE ${where.join(' AND ')}
       ORDER BY ce.starts_at ASC`,
      params,
    );
    // #1162 — `booked_on` is the row's own `booked_at`, and whether the booking
    // can still be cancelled is decided from the same numbers the DELETE uses.
    const services = await loadMemberEventServices(db, gymId, rows.map((r: any) => Number(r.class_session_id)), getRequestLocale(req));
    res.json(rows.map((r: any) => ({
      ...withoutCancellationTiming(r),
      professional_service: !!Number(r.professional_service),
      professional_services: services.get(Number(r.class_session_id)) ?? [],
      ...memberCancellation(r),
    })));
  } catch (err) {
    next(err);
  }
});

/**
 * #418: read-only weekly hours + holiday exceptions for the member's own gym,
 * used by the member calendar to grey out closed/out-of-hours slots. Reads
 * are open to any authenticated member — this isn't sensitive, gym-wide data
 * — unlike the admin CRUD in operating-hours.ts, which is ORGANIZATION-gated.
 */
meRouter.get('/operating-hours', requireRole('member'), requireFeatureEnabled('calendar.operating_hours'), async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  try {
    const [{ rows: weekly }, { rows: holidays }] = await Promise.all([
      db.query(
        `SELECT weekday, start_time, end_time FROM gym_operating_hours
         WHERE gym_id = ? AND deleted_at IS NULL ORDER BY weekday ASC, start_time ASC`,
        [gymId],
      ),
      db.query(
        `SELECT date_start, date_end, start_time, end_time, is_closed, annual_renewal
         FROM gym_holiday_hours WHERE gym_id = ? AND deleted_at IS NULL ORDER BY date_start ASC`,
        [gymId],
      ),
    ]);
    res.json({ weekly, holidays });
  } catch (err) {
    next(err);
  }
});

/**
 * P2.8: upcoming schedule for the current member with per-session status:
 *   - spots_left: capacity minus current booked/attended/no_show count
 *   - my_booking_status: their own booking on this session (or null)
 *   - my_waitlist_position: their queue position if waitlisted
 *   - access_locked: true if the class type is plan-restricted AND the member
 *     doesn't hold a qualifying active membership; front-ends render this as a
 *     lock icon rather than a Book button.
 */
meRouter.get('/schedule', requireRole('member'), requireFeatureEnabled('calendar.calendar'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    let memberId: number;
    try { memberId = await resolveMemberId(gymId, ctx); } catch { return res.json([]); }

    const from = (req.query.from as string) || new Date().toISOString();
    const to = req.query.to as string | undefined;
    const activityTypeId = req.query.activity_type_id as string | undefined;
    const trainerMembershipId = req.query.trainer_membership_id as string | undefined;
    // #1667: every future event is visible; an event that has already ended is
    // visible only to a member who was enrolled (a `booked` row), whatever the
    // attendance or the event's final status (completed, cancelled, ...). The
    // boundary is the end time so a class in progress stays on the calendar.
    const where: string[] = [
      "ce.gym_id = ?",
      `((ce.ends_at > UTC_TIMESTAMP() AND ce.status = 'scheduled')
        OR (ce.ends_at <= UTC_TIMESTAMP() AND EXISTS (
          SELECT 1 FROM calendar_event_bookings pb
          WHERE pb.calendar_event_id = ce.id AND pb.member_id = ? AND pb.status IN ('booked','pre_booked'))))`,
      "ce.deleted_at IS NULL",
      "ce.starts_at >= ?",
    ];
    const params: any[] = [gymId, memberId, from];
    // #2686: a Private event is visible only to a member staff added to it.
    where.push(memberCanSeeOccurrenceSql('ce', 'at'));
    params.push(memberId);
    if (to) { where.push('ce.starts_at <= ?'); params.push(to); }
    if (activityTypeId) { where.push('ce.activity_type_id = ?'); params.push(activityTypeId); }
    if (trainerMembershipId) { where.push('ce.trainer_membership_id = ?'); params.push(trainerMembershipId); }

    const { centerId, defaultCenterId } = getCenterContext(req);
    // #503 stage 6: an optional calendar-local center filter, independent from
    // the x-center-id header driving the rest of the app (#478's global
    // CenterSwitcher). It narrows within — never widens past — the header's
    // own authorization scoping below, so a member can't request a center
    // they aren't assigned to by passing this query param.
    // #3926: the Member's entitled locations bound every read; `center_id` is the
    // filter's choice inside them ('all', 'online', a center id), and with none the
    // app's active center keeps #478's behaviour within the scope.
    const filterCenterId = req.query.center_id as string | undefined;
    const locationScope = await memberLocationScope(db, gymId, memberId);
    const locationCond = locationFilterSql(locationScope, filterCenterId, centerId ?? defaultCenterId ?? null);
    if (locationCond) { where.push(locationCond.sql); params.push(...locationCond.params); }

    const { rows } = await db.query(
      // #503 stage 7: center_id/center_name are additive display fields for the
      // member calendar UI (the issue thread's "assigned ... center" requirement)
      // — center_id was already usable for filtering (stage 6) but never
      // returned for display.
      `SELECT ce.id, ce.activity_type_id, ce.starts_at, ce.ends_at,
              ce.status AS event_status,
              ce.allows_shared_booking,
              ${occurrenceName(req)} AS class_type_name, ${occurrenceDescription(req)} AS class_type_description,
              -- #2471: the occurrence's own description wins over the Activity Type's.
              COALESCE(NULLIF(TRIM(${eventDescription(req)}), ''), ${activityText(req, 'description')}) AS event_description,
              -- #1637: the event's own image (#1382), else the Activity Type's.
              COALESCE(NULLIF(TRIM(ce.image_url), ''), NULLIF(TRIM(at.image_url), '')) AS class_type_image_url,
              at.is_shareable,
              -- #976: the event's own colour, which is what the member
              -- calendar paints the event box with now. calendar_events.color
              -- is what the admin event form configures (pre-filled from the
              -- Activity Type), and the Activity Type's own colour is the
              -- fallback for an occurrence that never carried one -- a
              -- schedule-rule materialized session, or one created before the
              -- picker existed. NULL means no colour is configured, which the
              -- member app renders as the theme's own Calendar event colour
              -- rather than inventing one.
              COALESCE(ce.color, at.color) AS color,
              -- #4879: the occurrence's own intensity (1-5, NULL = not set), never the Activity's.
              ce.intensity_level,
              ce.center_id, c.name AS center_name,
              sp.name AS space_name,
              -- #3742: physical or Online, so the member sees where it is held.
              ce.location_type,
              ${memberTrainerNameSql('tm')} AS trainer_name,
              ${effectiveEventCapacitySql()} AS effective_capacity,
              COALESCE(ce.waitlist_mode, at.waitlist_mode) AS effective_waitlist_mode,
              CASE
                WHEN ce.trainer_membership_id IS NOT NULL AND ce.space_id IS NOT NULL
                THEN LEAST(COALESCE(tm.max_concurrent_groups, 1), COALESCE(sp.max_concurrent_groups, 1))
                ELSE 1
              END AS effective_max_groups,
              CASE
                WHEN ce.trainer_membership_id IS NOT NULL AND ce.space_id IS NOT NULL
                THEN (
                  SELECT COUNT(*) FROM calendar_events ce2
                  WHERE ce2.gym_id = ce.gym_id AND ce2.activity_type_id IS NOT NULL
                    AND ce2.trainer_membership_id = ce.trainer_membership_id
                    AND ce2.space_id = ce.space_id
                    AND ce2.starts_at = ce.starts_at AND ce2.ends_at = ce.ends_at
                    AND ce2.status <> 'cancelled' AND ce2.deleted_at IS NULL
                )
                ELSE 1
              END AS concurrent_groups_count,
              (
                SELECT COUNT(*) FROM calendar_event_bookings ceb
                WHERE ceb.calendar_event_id = ce.id AND ceb.status IN ('booked','pre_booked')
              ) AS booked_count,
              (
                -- Aggregate only: #503's privacy requirement means members may
                -- see the waiting count, never who is on the waitlist.
                SELECT COUNT(*) FROM calendar_event_bookings ceb
                WHERE ceb.calendar_event_id = ce.id AND ceb.status = 'waitlisted'
              ) AS waitlist_count,
              (
                SELECT ceb.status FROM calendar_event_bookings ceb
                WHERE ceb.calendar_event_id = ce.id AND ceb.member_id = ? AND ceb.status <> 'cancelled'
                LIMIT 1
              ) AS my_booking_status,
              (
                SELECT ceb.waitlist_position FROM calendar_event_bookings ceb
                WHERE ceb.calendar_event_id = ce.id AND ceb.member_id = ? AND ceb.status = 'waitlisted'
                LIMIT 1
              ) AS my_waitlist_position,
              (
                SELECT ceb.id FROM calendar_event_bookings ceb
                WHERE ceb.calendar_event_id = ce.id AND ceb.member_id = ? AND ceb.status <> 'cancelled'
                LIMIT 1
              ) AS my_booking_id,
              -- #1162: when the member's own booking was created, and the two
              -- numbers the cancellation rule is decided from (in SQL, so no
              -- DATETIME crosses a timezone on the way to the decision).
              (
                SELECT ceb.booked_at FROM calendar_event_bookings ceb
                WHERE ceb.calendar_event_id = ce.id AND ceb.member_id = ? AND ceb.status <> 'cancelled'
                LIMIT 1
              ) AS booked_on,
              (
                SELECT ${secondsSinceBookedSql('ceb')} FROM calendar_event_bookings ceb
                WHERE ceb.calendar_event_id = ce.id AND ceb.member_id = ? AND ceb.status <> 'cancelled'
                LIMIT 1
              ) AS seconds_since_booked,
              -- #1382: the member's own attendance, read-only. pending is
              -- unconfirmed and is reported as such, never as absent.
              (
                SELECT ceb.attendance_status FROM calendar_event_bookings ceb
                WHERE ceb.calendar_event_id = ce.id AND ceb.member_id = ? AND ceb.status IN ('booked','pre_booked')
                LIMIT 1
              ) AS my_attendance_status,
              -- #2587: the Professional Service the member's own booking uses.
              (
                SELECT ceb.professional_service_id FROM calendar_event_bookings ceb
                WHERE ceb.calendar_event_id = ce.id AND ceb.member_id = ? AND ceb.status IN ('booked','pre_booked')
                LIMIT 1
              ) AS my_professional_service_id,
              ${secondsUntilStartSql('ce')} AS seconds_until_start,
              ${professionalServiceLinkedSql('ce')} AS professional_service,
              (
                SELECT str.id FROM calendar_event_shared_training_requests str
                WHERE str.calendar_event_id = ce.id AND str.requesting_member_id = ?
                  AND str.status IN ('pending','approved')
                LIMIT 1
              ) AS my_shared_request_id,
              (
                SELECT str.status FROM calendar_event_shared_training_requests str
                WHERE str.calendar_event_id = ce.id AND str.requesting_member_id = ?
                  AND str.status IN ('pending','approved')
                LIMIT 1
              ) AS my_shared_request_status,
              (
                SELECT COUNT(*) FROM class_type_user_memberships ctum
                WHERE ctum.activity_type_id = ce.activity_type_id AND ctum.gym_id = ce.gym_id
              ) > 0 AND NOT EXISTS (
                SELECT 1 FROM plan_snapshots pa
                JOIN class_type_user_memberships ctum
                  ON ctum.membership_plan_id = pa.membership_plan_id AND ctum.gym_id = pa.gym_id
                WHERE pa.gym_id = ce.gym_id AND ${entitlingAssignmentSql('pa')}
                  AND ${assignmentCoversMemberSql('pa')}
                  AND ctum.activity_type_id = ce.activity_type_id
              ) AS access_locked
       FROM calendar_events ce
       LEFT JOIN activity_types at ON at.id = ce.activity_type_id
       LEFT JOIN centers c ON c.id = ce.center_id
       LEFT JOIN spaces sp ON sp.id = ce.space_id
       LEFT JOIN gym_memberships tm ON tm.id = ce.trainer_membership_id
       WHERE ${where.join(' AND ')}
       ORDER BY ce.starts_at ASC`,
      [memberId, memberId, memberId, memberId, memberId, memberId, memberId, memberId, memberId, memberId, ...params],
    );
    const now = new Date();
    const eventServices = await loadMemberEventServices(db, gymId, rows.map((r: any) => Number(r.id)), getRequestLocale(req));
    const shaped = rows.map((r: any) => {
      const booked = Number(r.booked_count);
      const cap = Number(r.effective_capacity);
      const isShareable = !!Number(r.is_shareable);
      const allowsShared = !!Number(r.allows_shared_booking);
      const accessLocked = !!Number(r.access_locked);
      const extraBooked = Math.max(0, booked - cap);
      const services = eventServices.get(Number(r.id)) ?? [];

      let availability_state: string;
      if (accessLocked) {
        availability_state = 'UNAVAILABLE';
      } else if (holdsPlace(r.my_booking_status)) {
        availability_state = 'BOOKED_BY_MEMBER';
      } else if (booked < cap) {
        availability_state = 'AVAILABLE';
      } else if (r.my_booking_status === 'waitlisted') {
        availability_state = 'WAITLISTED_BY_MEMBER';
      } else if (r.my_shared_request_id) {
        availability_state = 'SHARED_REQUESTED_BY_MEMBER';
      } else if (isShareable && allowsShared && extraBooked < 1) {
        availability_state = 'SHARED_REQUEST_AVAILABLE';
      } else if (isShareable && allowsShared && extraBooked >= 1) {
        availability_state = 'FULL';
      } else if (r.effective_waitlist_mode === 'open') {
        availability_state = 'WAITLIST_AVAILABLE';
      } else {
        // #503 stage 2: no waitlist to join — bookMemberOnSession would reject
        // this with a 409, so the member sees a full session with no action.
        availability_state = 'FULL';
      }

      return {
        ...withoutCancellationTiming(r),
        allows_shared_booking: allowsShared,
        is_shareable: isShareable,
        access_locked: accessLocked,
        spots_left: Math.max(0, cap - booked),
        // #1162 — the same rule the DELETE enforces: cancellable while the
        // event is 24 hours away or the booking is under 2 hours old; a
        // waiting-list place is leavable until the event starts.
        ...memberCancellation(r, r.my_booking_status ?? null),
        my_attendance_status: r.my_attendance_status ?? null,
        my_professional_service_id: r.my_professional_service_id != null ? Number(r.my_professional_service_id) : null,
        professional_service: !!Number(r.professional_service),
        // #2500 — each accepted service with its own capacity; the event's total is no substitute.
        professional_services: services,
        availability_state,
        // #503 stage 5: unified member read model — additive next to
        // availability_state, which stays as the source of booking-action UI.
        status: computeCalendarEventStatus(r.event_status, r.starts_at, r.ends_at, now),
        occupancy_status: computeOccupancyStatus(r.event_status, accessLocked, booked, cap, services),
        waitlist_status: r.effective_waitlist_mode,
        waitlist_count: Number(r.waitlist_count),
        // #976: explicit rather than left to the spread, because `null` here
        // is load-bearing — it is what tells the member app to fall back to
        // the theme's Calendar event colour instead of painting an inline one.
        color: r.color ?? null,
      };
    });
    res.json(shaped);
  } catch (err) { next(err); }
});

/**
 * #503 stage 6: a lightweight, member-facing trainer list for the calendar's
 * local filter panel. `/trainers` (api/src/api/trainers.ts) exposes the same
 * set but is admin-only (requireModuleAccess), so members need their own
 * read-only view — id + name only, no staff-facing fields like
 * role/user_id/max_concurrent_groups.
 *
 * #986: that set is "every active Staff record" and is decided in one place
 * (`domain/trainerAssignment.ts`), so this filter cannot offer a different
 * list of trainers from the one the admin assigns from.
 */
meRouter.get('/trainers', requireRole('member'), requireFeatureEnabled('calendar.calendar'), async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query(
      assignableTrainersSql(`gm.id, ${memberTrainerNameSql('gm')} AS name`),
      [gymId],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

/**
 * A lightweight, member-facing list of the gym's active activity types for the
 * calendar's activity filter. `/activity-types` is the staff router (behind the
 * ORGANIZATION module and `calendar.activities`, #3731), which a member can
 * never read — the Calendar asked it anyway, swallowed the 403 and so never
 * offered the filter. id + name + colour only, no staff-facing configuration.
 */
meRouter.get('/activity-types', requireRole('member'), requireFeatureEnabled('calendar.calendar'), async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query(
      `SELECT at.id, ${activityText(req, 'name')} AS name, at.color
         FROM activity_types at
        WHERE at.gym_id = ? AND at.status = 'active' AND at.deleted_at IS NULL
        ORDER BY at.name ASC`,
      [gymId],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

/**
 * #2674: the chosen service when it takes a family participant selection on this
 * occurrence — `family_only` (#2813: whatever its minimum), offered by the occurrence — with
 * its limits: the minimum is the service's, the maximum its effective capacity on
 * the occurrence (#2499, the figure `/me/schedule` reports). `null` otherwise.
 */
async function loadFamilyGroupService(
  gymId: string, sessionId: number, serviceId: number,
): Promise<{ min: number; max: number; sharedUnit: boolean } | null> {
  const { rows } = await db.query(
    'SELECT booking_type, sharing_type, min_participants FROM professional_services WHERE id = ? AND deleted_at IS NULL', [serviceId]);
  if (rows.length === 0 || !isFamilyGroupService(rows[0])) return null;
  const views = (await loadServiceCapacityViews(db, gymId, [sessionId])).get(sessionId) ?? [];
  const view = views.find((v) => v.id === serviceId);
  if (!view) return null; // not offered here: the gate refuses it as before
  return { min: Math.max(1, Number(rows[0].min_participants ?? 1)), max: view.capacity, sharedUnit: sharesFamilyUnit(rows[0]) };
}

/**
 * #2851: the occurrence's one `family_only` service, when it offers exactly one —
 * the service the Members App shows the family selection for when the member
 * has not picked one (`groupServiceOf()`'s fallback). `null` otherwise.
 */
async function soleFamilyGroupServiceId(gymId: string, sessionId: number): Promise<number | null> {
  const views = (await loadServiceCapacityViews(db, gymId, [sessionId])).get(sessionId) ?? [];
  if (views.length === 0) return null;
  const ids = [...new Set(views.map((v) => Number(v.id)))];
  const { rows } = await db.query(
    `SELECT id, booking_type FROM professional_services WHERE id IN (${ids.map(() => '?').join(', ')}) AND deleted_at IS NULL`, ids);
  const family = rows.filter((r: any) => isFamilyGroupService(r)).map((r: any) => Number(r.id));
  return family.length === 1 ? family[0] : null;
}

/**
 * #2813 §5: one individual booking per selected family member, in the caller's
 * transaction — no group. Each member passes the booking gate and counts toward
 * the service's places (#1984 stage 2a); every row records the initiator as
 * `booked_by_member_id`. #2902: the family booking reserves **one** unit (#2605),
 * on its first row, however many members attend — and spends one
 * (`spendSessionForBooking()` treats the rows as one family booking). The bookings are all-or-
 * nothing: a member who would be refused or waitlisted rolls every one back.
 * #2850: with `bookerAttends` false the booker books only the selected family
 * members (a parent booking for their children) and holds no booking of their
 * own; they are still recorded as the initiator.
 * #4493 stage 2: the one unit is the rule only while the service's Sharing Type
 * is `family` (`sharedUnit`); an `individual` service reserves one unit on every
 * row, each refused (`no_available_balance`, rolling the family back) when the
 * family's wallet has no unit left for it.
 */
async function bookFamilyMembers(tx: Tx, input: {
  gymId: string; memberId: number; sessionId: number; serviceId: number;
  partnerIds: number[]; min: number; max: number; sharedUnit: boolean; actor: string | null; bookerAttends: boolean;
}) {
  const { gymId, memberId, sessionId, serviceId, partnerIds, actor, bookerAttends } = input;
  const family = await loadEligibleAssignees(tx, gymId, memberId);
  const judged = judgeFamilyParticipants({
    bookerId: memberId, partnerIds, familyMemberIds: family.map((m) => m.member_id), min: input.min, max: input.max,
    bookerAttends,
  });
  if (!judged.ok) {
    throw Object.assign(new Error(FAMILY_GROUP_MESSAGES[judged.code]), {
      status: judged.code === 'participant_not_in_family' ? 403 : 400, code: judged.code,
    });
  }
  const ids: number[] = [];
  let first: any = null;
  for (const id of bookerAttends ? [memberId, ...partnerIds] : partnerIds) {
    const row = await bookMemberOnSession(gymId, id, sessionId, false, false, tx, false, actor, serviceId, first === null || !input.sharedUnit);
    if (row.status !== 'booked') {
      throw Object.assign(new Error('There are not enough places for every participant'), { status: 409, code: 'group_requires_places' });
    }
    if (first === null) first = row;
    ids.push(Number(row.id));
  }
  const ph = ids.map(() => '?').join(', ');
  await tx.query(
    `UPDATE calendar_event_bookings SET booked_by_member_id = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
      WHERE gym_id = ? AND id IN (${ph})`,
    [memberId, actor, gymId, ...ids]);
  return { ...first, booker_attends: bookerAttends, participant_booking_ids: bookerAttends ? ids.slice(1) : ids };
}

/**
 * #2674 §2/§3: the members of the caller's Family, the participants a family
 * group booking may name (the caller first, then alphabetically). `[]` when the
 * caller belongs to no family. The caller is never named by the request.
 */
meRouter.get('/family-members', requireRole('member'), requireFeatureEnabled('calendar.calendar'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  try {
    const memberId = await resolveMemberId(ctx.gymId, ctx);
    const family = await loadEligibleAssignees(db, ctx.gymId, memberId);
    const self = family.find((m) => m.member_id === memberId);
    const others = family.filter((m) => m.member_id !== memberId).sort((a, b) => a.name.localeCompare(b.name));
    res.json({ member_id: memberId, members: [...(self ? [self] : []), ...others].map((m) => ({ member_id: m.member_id, name: m.name })) });
  } catch (err) { next(err); }
});

/**
 * #3156 — the Family section of the avatar menu: every member of the caller's
 * Family (the caller included) with their name, photo pair and whether they own
 * it, owner first, then alphabetically. The caller is never named by the request,
 * and a member alone in their family reads a list of one. Not behind a feature
 * flag: the menu is on every page, as Profile is.
 */
meRouter.get('/family', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  try {
    const memberId = await resolveMemberId(ctx.gymId, ctx);
    const { rows } = await db.query<any>(
      `SELECT fm.member_id, m.name, fm.is_owner, fm.is_viewer, m.image_url, m.image_thumbnail_url, m.modified_at
         FROM family_members me
         JOIN family_members fm ON fm.family_id = me.family_id AND fm.gym_id = me.gym_id
         JOIN members m ON m.id = fm.member_id AND m.gym_id = fm.gym_id AND m.deleted_at IS NULL
        WHERE me.gym_id = ? AND me.member_id = ?
        ORDER BY fm.is_owner DESC, m.name ASC, fm.member_id ASC`,
      [ctx.gymId, memberId]);
    const callerIsOwner = rows.some((r: any) => Number(r.member_id) === memberId && Number(r.is_owner) === 1);
    res.json({
      member_id: memberId,
      // #4309: the Family Owner manages the other members' Viewer role.
      can_manage_viewers: callerIsOwner && rows.length > 1,
      members: rows.map((r: any) => ({
        member_id: Number(r.member_id),
        name: r.name,
        is_owner: Number(r.is_owner) === 1,
        is_viewer: isFamilyViewer(r),
        image_url: r.image_url ?? null,
        image_thumbnail_url: r.image_thumbnail_url ?? null,
        modified_at: r.modified_at ?? null,
      })),
    });
  } catch (err) { next(err); }
});

/**
 * PUT /me/family/members/:memberId/viewer — #4309. The Family Owner gives
 * (`{ is_viewer: true }`) or removes (`false`) another family member's Viewer
 * role: read access to the family's Payments and Purchases, no purchase or
 * payment right. Only the owner (403 `family_owner_only`), only a member of the
 * caller's own family (404), never the owner (400). Audited against the family.
 */
meRouter.put('/family/members/:memberId/viewer', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const targetId = Number(req.params.memberId);
  if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: 'Invalid member id' });
  const parsed = parseViewerInput(req.body);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  try {
    const memberId = await resolveMemberId(ctx.gymId, ctx);
    const out = await setFamilyViewer(ctx.gymId, { kind: 'owner', callerMemberId: memberId }, targetId, parsed.isViewer, resolveRequestActor(ctx));
    if (!out.ok) return res.status(out.refusal.status).json({ error: out.refusal.code, message: out.refusal.message });
    if (out.previous !== parsed.isViewer) {
      recordAudit(req, {
        action: parsed.isViewer ? 'grant_viewer' : 'remove_viewer', entityType: 'family', entityId: out.familyId,
        previous: { member_id: targetId, is_viewer: out.previous }, next: { member_id: targetId, is_viewer: parsed.isViewer },
      });
    }
    res.json({ member_id: targetId, is_viewer: parsed.isViewer });
  } catch (err) { next(err); }
});

/** Book self on a session. Returns the booking with booked/waitlisted status. */
meRouter.post('/bookings', requireRole('member'), requireFeatureEnabled('calendar.calendar'), requireFeatureEnabled('member_web.my_bookings'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { class_session_id } = req.body;
  if (!class_session_id) return res.status(400).json({ error: 'class_session_id is required' });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    // #2686: a Private event is never self-booked, and is not acknowledged to a
    // member who cannot see it (staff add members through POST /bookings).
    const { rows: privacy } = Number.isInteger(Number(class_session_id)) ? await db.query(
      `SELECT ${privateOccurrenceSql('ce', 'at')} AS is_private, ce.ends_at <= UTC_TIMESTAMP() AS has_ended
         FROM calendar_events ce LEFT JOIN activity_types at ON at.id = ce.activity_type_id
        WHERE ce.id = ? AND ce.gym_id = ?`,
      [Number(class_session_id), gymId],
    ) : { rows: [] as any[] };
    if (privacy.length > 0 && Number(privacy[0].is_private) === 1) {
      return res.status(404).json({ error: 'Session not found', code: PRIVATE_EVENT_CODE });
    }
    // The calendar stops offering an event at its end time (#1667), so one in progress may still
    // be booked. Only staff record a booking on an ended event (#4498, a late walk-in).
    if (privacy.length > 0 && Number(privacy[0].has_ended) === 1) {
      return res.status(400).json({ error: 'This session has already ended.', code: 'session_ended' });
    }
    // #1985: the service the member picked when several qualify; null = none picked.
    const rawService = req.body.professional_service_id;
    const chosenService = rawService == null || rawService === '' ? null : Number(rawService);
    if (chosenService !== null && (!Number.isInteger(chosenService) || chosenService <= 0)) {
      return res.status(400).json({ error: 'professional_service_id must be a positive integer' });
    }
    const actor = resolveRequestActor(ctx);
    // #2851: a family selection sent with no service picked names the occurrence's
    // one `family_only` service, the one the screen showed the selection for — the
    // selection must never fall through to the Duo path and book only two of them.
    const sentSelection = req.body.participant_member_ids !== undefined || req.body.booker_attends !== undefined;
    const groupServiceId = chosenService ?? (sentSelection && Number.isInteger(Number(class_session_id))
      ? await soleFamilyGroupServiceId(gymId, Number(class_session_id)) : null);
    // #2674/#2813: a `family_only` service books the initiator plus the family
    // members they selected, one individual booking each, bounded by the service.
    const groupService = groupServiceId === null ? null : await loadFamilyGroupService(gymId, Number(class_session_id), groupServiceId);
    if (groupService) {
      const parsedGroup = parseParticipantIds(req.body.participant_member_ids, memberId, Number.MAX_SAFE_INTEGER);
      if (!parsedGroup.ok) return res.status(400).json({ error: parsedGroup.error });
      const attends = parseBookerAttends(req.body.booker_attends);
      if (!attends.ok) return res.status(400).json({ error: attends.error });
      const result = await db.transaction((tx) => bookFamilyMembers(tx, {
        gymId, memberId, sessionId: Number(class_session_id), serviceId: groupServiceId!,
        partnerIds: parsedGroup.partnerIds, min: groupService.min, max: groupService.max, sharedUnit: groupService.sharedUnit, actor,
        bookerAttends: attends.value,
      }));
      return res.status(201).json(result);
    }
    // #1984 stage 2b-1: an optional second participant makes this a Duo booking,
    // written as one unit in one transaction.
    const parsed = parseParticipantIds(req.body.participant_member_ids, memberId);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    let result;
    if (parsed.partnerIds.length === 0) {
      result = await bookMemberOnSession(gymId, memberId, Number(class_session_id), false, false, undefined, false, actor, chosenService);
    } else {
      const partnerId = parsed.partnerIds[0];
      result = await db.transaction(async (tx) => {
        const { rows: partner } = await tx.query(
          'SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [partnerId, gymId]);
        if (partner.length === 0 || !(await membersShareCoverage(tx, gymId, memberId, partnerId))) {
          throw Object.assign(new Error('The participant is not linked to you through plan coverage'), { status: 403, code: 'participant_not_linked' });
        }
        const first = await bookMemberOnSession(gymId, memberId, Number(class_session_id), false, false, tx, false, actor, chosenService);
        const second = await bookMemberOnSession(gymId, partnerId, Number(class_session_id), false, false, tx, false, actor, chosenService, false);
        if (first.status !== 'booked' || second.status !== 'booked') {
          // A Duo has no waiting-list path: both places or neither.
          throw Object.assign(new Error('There are not enough places for two participants'), { status: 409, code: 'duo_requires_places' });
        }
        const groupId = newBookingGroupId();
        await tx.query(
          'UPDATE calendar_event_bookings SET booking_group_id = ?, booked_by_member_id = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id IN (?, ?) AND gym_id = ?',
          [groupId, memberId, actor, first.id, second.id, gymId]);
        return { ...first, booking_group_id: groupId, partner_booking_id: second.id };
      });
    }
    // #1113 §1/§7: no alert. The member just performed this action and the
    // response is their confirmation, so a persistent `booking_confirmed` (or
    // `waitlist_joined`) row told them something they had just done — which is
    // the redundancy the ticket removes, at the point the notification is
    // *generated* rather than by hiding it in the Alerts page (§4).
    //
    // The distinction is who acted, not what happened: staff adding a member to
    // an occurrence or to its waiting list still alerts them (`bookings.ts`,
    // #980 stage 2's `Q2`), because that is news. Cancelling is the same rule
    // and already held — `DELETE /me/bookings/:id` below tells the canceller
    // nothing and alerts only the member it *promotes* off the waiting list.
    //
    // What the member does get is the one alert they cannot know about
    // themselves: the 2-hour reminder (#1113 §2), raised by
    // `POST /booking-reminders/run` for the booking this request just created.
    res.status(201).json(result);
  } catch (err: any) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'You already have a booking for this session.' });
    if (err.status) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        // #1189 stage 4: the refusal names the services that would unlock the
        // booking, so the Members App can route to buying one.
        ...(err.professional_services ? { professional_services: err.professional_services } : {}),
      });
    }
    next(err);
  }
});

/**
 * P3.4: caller's class packages with lazy status flip so the client can
 * render "expired" without duplicating the rule.
 */
meRouter.get('/class-packages', requireRole('member'), requireFeatureEnabled('organization.class_packages'), requireFeatureEnabled('member_web.my_membership'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(
      `SELECT ucp.id, ucp.sessions_remaining, ucp.expires_at, ucp.purchased_at, ucp.status,
              cp.name AS package_name, cp.number_of_sessions AS package_sessions, cp.price AS package_price
       FROM user_class_packages ucp
       JOIN class_packages cp ON cp.id = ucp.class_package_id
       WHERE ucp.gym_id = ? AND ucp.member_id = ?
       ORDER BY ucp.purchased_at DESC`,
      [gymId, memberId],
    );
    const shaped = rows.map((r: any) => {
      let status = r.status;
      if (status === 'active' && Number(r.sessions_remaining) <= 0) status = 'consumed';
      else if (status === 'active' && r.expires_at && new Date(r.expires_at) < new Date()) status = 'expired';
      return { ...r, status };
    });
    res.json(shaped);
  } catch (err) { next(err); }
});

/**
 * #2901: a member who cancels their booking of a `family_only` service cancels
 * the family booking — every other live booking of the same occurrence and
 * service held by a member of their family (individual rows, no group, #2813) —
 * and each of those members is told who cancelled
 * (`family_booking_cancelled`, `cancelled_by_name`). The cancelling member is
 * not alerted. This replaces #2813 §6's "only below the service's minimum".
 */
async function cancelFamilyBooking(
  gymId: string, memberId: number,
  booking: { class_session_id: number; professional_service_id: number; title: string; starts_at: string },
  actor: string | null,
): Promise<{ promotedMemberIds: number[] }> {
  const family = (await loadEligibleAssignees(db, gymId, memberId)).map((m) => m.member_id).filter((id) => id !== memberId);
  if (family.length === 0) return { promotedMemberIds: [] };
  const ph = family.map(() => '?').join(', ');
  const { rows } = await db.query(
    `SELECT id, member_id FROM calendar_event_bookings
      WHERE gym_id = ? AND calendar_event_id = ? AND professional_service_id = ? AND status IN ('booked','pre_booked')
        AND booking_group_id IS NULL AND member_id IN (${ph})`,
    [gymId, booking.class_session_id, booking.professional_service_id, ...family]);
  if (rows.length === 0) return { promotedMemberIds: [] };
  const { rows: me } = await db.query('SELECT name FROM members WHERE id = ? AND gym_id = ?', [memberId, gymId]);
  return cancelPartnerBookings(gymId, rows as any[], actor, {
    sessionId: Number(booking.class_session_id), title: booking.title, starts_at: booking.starts_at,
    type: 'family_booking_cancelled',
    extra: { cancelled_by_name: (me as any[])[0]?.name ?? null },
  });
}

/** Cancel own booking. Rejected once the session has already started. */
meRouter.delete('/bookings/:id', requireRole('member'), requireFeatureEnabled('calendar.calendar'), requireFeatureEnabled('member_web.my_bookings'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId, gymMembershipId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(
      `SELECT ceb.id, ceb.status, ceb.booking_group_id, ceb.calendar_event_id AS class_session_id, ce.starts_at,
              ceb.professional_service_id, ps.booking_type,
              COALESCE(at.name, ce.title) AS title,
              ${secondsUntilStartSql('ce')} AS seconds_until_start,
              ${secondsSinceBookedSql('ceb')} AS seconds_since_booked,
              ${professionalServiceLinkedSql('ce')} AS professional_service
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
       LEFT JOIN activity_types at ON at.id = ce.activity_type_id
       LEFT JOIN professional_services ps ON ps.id = ceb.professional_service_id
       WHERE ceb.id = ? AND ceb.gym_id = ? AND ceb.member_id = ?`,
      [req.params.id, gymId, memberId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Booking not found' });
    // #1162 §9 — enforced here, from the same numbers the reads report
    // `can_cancel` from, so the Members App reflects the server's answer.
    const { can_cancel, cancellation_block } = memberCancellation(rows[0]);
    if (!can_cancel) {
      if (cancellation_block === 'already_started') {
        return res.status(400).json({ error: 'Cannot cancel a booking after the session has started.', code: 'already_started' });
      }
      return res.status(409).json({
        error: `Bookings cannot be cancelled less than ${CANCELLATION_NOTICE_HOURS} hours before the event starts, once the booking is more than ${CANCELLATION_GRACE_HOURS} hours old.`,
        code: 'cancellation_window_closed',
        professional_service: !!Number(rows[0].professional_service),
        notice_hours: CANCELLATION_NOTICE_HOURS,
        grace_hours: CANCELLATION_GRACE_HOURS,
      });
    }
    // #1189 stage 3: a member's cancellation that reaches here was allowed
    // free of charge (outside the notice window, or inside the grace period).
    const cancelResult = await cancelBooking(gymId, Number(req.params.id), gymMembershipId, { spendLateCancel: false, actor: resolveRequestActor(ctx) });
    const promoted = cancelResult.promotedMemberId ? [Number(cancelResult.promotedMemberId)] : [];
    // #1984 stage 2b-1: cancelling one participant of a Duo cancels the group
    // and tells the other participant.
    if (rows[0].booking_group_id) {
      const grp = await cancelGroupPartners(gymId, rows[0].booking_group_id, Number(req.params.id), resolveRequestActor(ctx), {
        sessionId: Number(rows[0].class_session_id), title: rows[0].title, starts_at: rows[0].starts_at,
      });
      promoted.push(...grp.promotedMemberIds);
    } else if (holdsPlace(rows[0].status) && rows[0].booking_type === 'family_only') {
      // #2901: cancelling a Family Only booking cancels it for the whole family.
      const fam = await cancelFamilyBooking(gymId, memberId, rows[0], resolveRequestActor(ctx));
      promoted.push(...fam.promotedMemberIds);
    }
    for (const pid of promoted) {
      sendNotification(gymId, pid, 'promoted_from_waitlist', 'session',
        rows[0].class_session_id, { title: rows[0].title, starts_at: rows[0].starts_at });
    }
    res.status(204).send();
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** Submit a shared-training request for a session the member wants to join. */
meRouter.post('/shared-training-requests', requireRole('member'), requireFeatureEnabled('calendar.member_calendar'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { class_session_id, notes } = req.body;
  if (!class_session_id) return res.status(400).json({ error: 'class_session_id is required' });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const validationErr = await validateSharedRequest(gymId, Number(class_session_id), memberId);
    if (validationErr) return res.status(validationErr.status).json({ error: validationErr.message, code: validationErr.code });

    const { rows: sessionRows } = await db.query<{ activity_type_id: number }>(
      'SELECT activity_type_id FROM calendar_events WHERE id = ? AND gym_id = ?',
      [class_session_id, gymId],
    );
    if (sessionRows.length === 0) return res.status(404).json({ error: 'Session not found' });
    const { insertId } = await db.query(
      `INSERT INTO calendar_event_shared_training_requests
         (gym_id, calendar_event_id, requesting_member_id, activity_type_id, status, notes, created_at)
       VALUES (?, ?, ?, ?, 'pending', ?, UTC_TIMESTAMP())`,
      [gymId, class_session_id, memberId, sessionRows[0].activity_type_id, notes ?? null],
    );
    const { rows } = await db.query(
      `SELECT *, calendar_event_id AS class_session_id
       FROM calendar_event_shared_training_requests WHERE id = ?`,
      [insertId],
    );
    res.status(201).json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    next(err);
  }
});

/** Member views their own shared training requests. */
meRouter.get('/shared-training-requests', requireRole('member'), requireFeatureEnabled('calendar.member_calendar'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(
      `SELECT str.*, str.calendar_event_id AS class_session_id,
              at.name AS activity_type_name,
              ce.starts_at AS session_starts_at, ce.ends_at AS session_ends_at,
              sp.name AS space_name, ${memberTrainerNameSql('tm')} AS trainer_name
       FROM calendar_event_shared_training_requests str
       JOIN activity_types at ON at.id = str.activity_type_id
       JOIN calendar_events ce ON ce.id = str.calendar_event_id
       LEFT JOIN spaces sp ON sp.id = ce.space_id
       LEFT JOIN gym_memberships tm ON tm.id = ce.trainer_membership_id
       WHERE str.gym_id = ? AND str.requesting_member_id = ?
       ORDER BY str.created_at DESC`,
      [gymId, memberId],
    );
    res.json(rows);
  } catch (e) { next(e); }
});

/** Cancel own pending shared-training request. */
meRouter.delete('/shared-training-requests/:id', requireRole('member'), requireFeatureEnabled('calendar.member_calendar'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(
      `SELECT id, status FROM calendar_event_shared_training_requests
       WHERE id = ? AND gym_id = ? AND requesting_member_id = ?`,
      [req.params.id, gymId, memberId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Request not found' });
    if (rows[0].status !== 'pending') return res.status(409).json({ error: `Cannot cancel a ${rows[0].status} request` });
    await db.query(
      "UPDATE calendar_event_shared_training_requests SET status = 'cancelled' WHERE id = ?",
      [req.params.id],
    );
    res.status(204).send();
  } catch (err) { next(err); }
});

/**
 * #55: caller's active training plans (plural — a member can have several
 * active plans at once), each with its full clone tree (workouts -> blocks
 * -> exercises).
 */
// #3731 stage 4: read only by My Training's My Training Plan tab, so it is behind that tab's flag too.
meRouter.get('/training-plans', requireRole('member'), requireFeatureEnabled('training.training_plans'), requireFeatureEnabled('member_web.my_products'), requireFeatureEnabled('member_web.my_products.plan'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    let memberId: number;
    try { memberId = await resolveMemberId(gymId, ctx); } catch { return res.json([]); }
    // #1540: the member's profile gender picks which exercise image is shown.
    const { rows: gRows } = await db.query('SELECT gender FROM members WHERE id = ? AND gym_id = ?', [memberId, gymId]);
    // #1967: a plan applies only from its start_date through its end_date, in the gym's zone.
    const today = gymToday(new Date(), await gymTimeZone(gymId));
    const q = typeof req.query.date === 'string' ? req.query.date : '';
    if (q && !/^\d{4}-\d{2}-\d{2}$/.test(q)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    const selected = q || today;
    // A past date answers with the plans that applied then, including ones since
    // completed, expired or cancelled; today and later keep the current-plan rules.
    const historical = selected < today;
    const statusSql = historical ? "tp.status IN ('active', 'completed', 'expired', 'cancelled')" : "tp.status = 'active'";
    const { rows } = await db.query(
      `${planTreeSelect(getRequestLocale(req), imageSexForGender(gRows[0]?.gender))}
       WHERE tp.gym_id = ? AND tp.member_id = ? AND ${statusSql}
         AND (tp.start_date IS NULL OR tp.start_date <= ?)
         AND (tp.end_date IS NULL OR tp.end_date >= ?)
       ORDER BY tp.created_at DESC, tp.id DESC`,
      [gymId, memberId, selected, selected],
    );
    res.json((rows as any[]).map((plan) => localizeTrainingPlanForMember(localizeWorkoutsForMember(plan))));
  } catch (err) { next(err); }
});

/**
 * #1370: Day / Last 7 Days / Last 30 Days completed-over-scheduled workouts, in the gym's zone.
 * #4719: `numbered` carries the numbered workouts of the selected date's week.
 * #4762: `plan_in_week` says whether a plan counted here is in force in that week (Home's donut).
 */
meRouter.get('/training-progress', requireRole('member'), requireFeatureEnabled('training'), requireFeatureEnabled('member_web.my_products'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows: gym } = await db.query('SELECT time_zone, first_day_of_week FROM gyms WHERE id = ?', [gymId]);
    const tz: string = gym[0]?.time_zone ?? 'Europe/Madrid';
    const today = gymToday(new Date(), tz);
    const q = typeof req.query.date === 'string' ? req.query.date : '';
    if (q && !/^\d{4}-\d{2}-\d{2}$/.test(q)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    const selected = q || today;
    const { rows: blocks } = await db.query(
      `SELECT w.id AS workout_id, w.training_plan_id, w.position, w.scheduled_weekday, w.numbered_day, wb.id AS block_id,
              DATE_FORMAT(tp.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(tp.end_date, '%Y-%m-%d') AS end_date
       FROM workouts w
       JOIN member_training_plans tp ON tp.id = w.training_plan_id
       LEFT JOIN workout_blocks wb ON wb.workout_id = w.id AND wb.deleted_at IS NULL
       WHERE tp.gym_id = ? AND tp.member_id = ? AND tp.status = 'active'
         AND w.deleted_at IS NULL`,
      [gymId, memberId],
    );
    // #3494: a workout with no weekday is listed (and counted) every day, as the page and its
    // day circle already list it (#1709), and only inside its plan's own dates.
    const byWorkout = new Map<number, PlannedWorkout>();
    for (const r of blocks as any[]) {
      const w = byWorkout.get(r.workout_id) ?? {
        id: r.workout_id, planId: r.training_plan_id, position: Number(r.position ?? 0),
        weekday: r.scheduled_weekday, numberedDay: r.numbered_day ?? null, blockIds: [] as number[],
        startDate: r.start_date ?? null, endDate: r.end_date ?? null,
      };
      if (r.block_id != null) w.blockIds.push(r.block_id);
      byWorkout.set(r.workout_id, w);
    }
    // The rolling week ending on the selected date and its calendar month (#3401).
    const [monthFrom, monthTo] = calendarMonthRange(selected, today);
    const weekFrom = DateTime.fromISO(selected).minus({ days: ROLLING_WEEK_DAYS }).toISODate() as string;
    // #4719: a numbered workout is counted by whole weeks, so the logs reach the Monday of the
    // month's first week and the Sunday of the selected one.
    const monthWeek = trainingWeekStart(monthFrom);
    const weekTo = DateTime.fromISO(trainingWeekStart(selected)).plus({ days: 6 }).toISODate() as string;
    const from = monthWeek < weekFrom ? monthWeek : weekFrom;
    const to = monthTo > weekTo ? monthTo : weekTo;
    const [{ rows: logRows }, selections, { rows: planRows }] = await Promise.all([
      db.query(
        `SELECT workout_block_id, DATE_FORMAT(logged_date, '%Y-%m-%d') AS d, level FROM workout_block_logs
         WHERE gym_id = ? AND member_id = ? AND logged_date BETWEEN ? AND ?`,
        [gymId, memberId, from, to],
      ),
      loadWorkoutSelections(gymId, memberId, from, to),
      db.query(
        `SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS to_date
         FROM member_training_plans WHERE gym_id = ? AND member_id = ? AND status = 'active'`,
        [gymId, memberId],
      ),
    ]);
    const workouts = [...byWorkout.values()];
    applySelections(workouts, selections);
    const logs = (logRows as any[]).map((l) => ({ blockId: l.workout_block_id, date: l.d, level: l.level }));
    const progress = trainingProgress(workouts, logs, today, Number(gym[0]?.first_day_of_week ?? 1), selected);
    res.json({
      ...progress,
      today,
      plan_in_week: anyPlanInWeek((planRows as any[]).map((r) => ({ from: r.from_date, to: r.to_date })), selected),
      numbered: await numberedWorkoutsView({
        gymId, memberId, workouts, logs, selections, selected, today, weekCompleted: progress.week.completed,
      }),
    });
  } catch (err) { next(err); }
});

/**
 * #361: caller's own active nutrition plan with full hierarchy (days -> meals ->
 * items, restrictions, goals). Used by the Home "Today's Nutrition Plan" card
 * (client-side filtered to today's weekday) and the My Nutrition page (full view).
 * Mirrors member-nutrition-plans.ts's staff-facing `/:id/hierarchy`, scoped to
 * the caller instead of an arbitrary member_id.
 */
meRouter.get('/nutrition-plan', requireRole('member'), requireFeatureEnabled('nutrition.nutrition_plans'), requireFeatureEnabled('member_web.my_nutrition'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    let memberId: number;
    try { memberId = await resolveMemberId(gymId, ctx); } catch { return res.json({ plan: null }); }

    const parsedDate = parseNutritionPlanDate(req.query.date);
    if (parsedDate === null) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    const onDate = parsedDate ?? new Date().toISOString().slice(0, 10);

    const { rows: planRows } = await db.query(
      // #3491: `member_notes` is the plan header's text under the name on My Nutrition.
      // #4014 stage 3: the three texts' translations, localized below for the member.
      `SELECT id, name, description, member_notes, start_date, end_date, restrictions_frequency,
              ${memberNutritionPlanTextColumns('mnp', getRequestLocale(req))}
       FROM member_nutrition_plans mnp
       WHERE gym_id = ? AND member_id = ? AND ${planEffectiveOnSql('mnp')}
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [gymId, memberId, onDate, onDate],
    );
    if (planRows.length === 0) return res.json({ plan: null });
    const plan = localizeMemberNutritionPlanForMember(planRows[0]);

    const { rows: dayRows } = await db.query(
      'SELECT id, weekday, position FROM member_nutrition_plan_days WHERE member_nutrition_plan_id = ? AND gym_id = ? ORDER BY position ASC',
      [plan.id, gymId],
    );
    const days = await Promise.all(dayRows.map(async (day: any) => {
      const { rows: mealRows } = await db.query(
        // #3328 stage 2: the meal's Base Meal (localized name, description, image) rides beside it.
        `SELECT m.id, m.notes, m.position, ${baseMealColumnsSql(getRequestLocale(req))}
           FROM member_nutrition_plan_meals m ${BASE_MEAL_JOIN_SQL}
          WHERE m.member_nutrition_plan_day_id = ? AND m.gym_id = ? ORDER BY m.position ASC`,
        [day.id, gymId],
      );
      const meals = await Promise.all(mealRows.map(async (meal: any) => {
        // `image_url` is the library item's own image (#417 stage 3); the member
        // app renders it on the food card (#722) and falls back to a placeholder
        // when it is null.
        const { rows: items } = await db.query(
          `SELECT i.id, COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
                  i.component_type, i.quantity, i.unit, i.position, nli.image_url,
                  ${localizedDescriptionSql('nli', getRequestLocale(req))} AS description
           FROM member_nutrition_plan_meal_items i
           JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(i.base_nutrition_library_item_id, i.nutrition_library_item_id)
           WHERE i.meal_id = ?
           ORDER BY i.position ASC`,
          [meal.id],
        );
        return { ...meal, items };
      }));
      return { ...day, meals };
    }));

    // Nutritional qualities (#722 §5) are read once for the whole plan, not per
    // item: a plan is days x meals x items and the member app shows the chips on
    // every food card, so a per-item query would be a third level of N+1.
    const allItems: any[] = days.flatMap((day: any) => day.meals.flatMap((meal: any) => meal.items));
    const qualitiesMap = await loadQualitiesMap(
      [...new Set(allItems.map((item) => item.nutrition_library_item_id))],
    );
    for (const item of allItems) {
      item.qualities = qualitiesMap[item.nutrition_library_item_id] ?? [];
    }

    // #932 §1: a dietary restriction *is* a Nutrition Library food
    // (`nutrition_library_item_id` is NOT NULL), so its name is resolved in the
    // caller's locale and its image is the library item's own — the same
    // `image_url` the meal foods above already carry. There is no second image
    // source for My Nutrition (§3).
    const { rows: restrictionRows } = await db.query(
      `SELECT r.id, COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id) AS nutrition_library_item_id, ${localizedNameExpr('nli', getRequestLocale(req))},
              nli.image_url, r.applies_all_days
       FROM member_nutrition_plan_restrictions r
       JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(r.base_nutrition_library_item_id, r.nutrition_library_item_id)
       WHERE r.member_nutrition_plan_id = ? AND r.gym_id = ?
       ORDER BY r.position ASC, r.id ASC`,
      [plan.id, gymId],
    );

    // #932 §2/§3: a goal is a slug, not a food, so its picture is the food
    // staff chose to illustrate it with (`nutrition_library_item_id`, migration
    // 233) — the library item's own `image_url`, the same source the meal foods
    // and the restrictions above read. A goal illustrated by nothing carries
    // `null`, which the page renders as the standard fallback.
    const { rows: goalRows } = await db.query(
      `SELECT g.id, g.item_name, g.quantity, g.unit, g.frequency, g.applies_all_days,
              COALESCE(g.base_nutrition_library_item_id, g.nutrition_library_item_id) AS nutrition_library_item_id,
              COALESCE(ng.image_thumbnail_url, ng.image_url, nli.image_url) AS image_url
       FROM member_nutrition_plan_goals g
       LEFT JOIN nutrition_library_item_catalogue nli ON nli.id = COALESCE(g.base_nutrition_library_item_id, g.nutrition_library_item_id)
       ${NUTRITION_GOAL_IMAGE_JOIN_SQL}
       WHERE g.member_nutrition_plan_id = ? AND g.gym_id = ?
       ORDER BY g.position ASC, g.id ASC`,
      [plan.id, gymId],
    );

    res.json({ plan: { ...plan, days, restrictions: restrictionRows, goals: goalRows } });
  } catch (err) { next(err); }
});

/**
 * #1603/#1957: goals and dietary restrictions of every assignment that has been in force, each with
 * its assignment's range. Both apply on every day of that range (`applies_all_days`).
 */
async function planRequirements(gymId: string, memberId: number): Promise<PlanRequirements> {
  const plans = `JOIN member_nutrition_plans p ON p.id = x.member_nutrition_plan_id AND p.gym_id = x.gym_id
     WHERE x.gym_id = ? AND p.member_id = ? AND (p.status = 'active' OR (p.status = 'completed' AND p.end_date IS NOT NULL))`;
  const cols = `x.id, x.member_nutrition_plan_id AS plan_id, DATE_FORMAT(p.start_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(p.end_date, '%Y-%m-%d') AS to_date`;
  const { rows: g } = await db.query(`SELECT ${cols} FROM member_nutrition_plan_goals x ${plans}`, [gymId, memberId]);
  const { rows: r } = await db.query(`SELECT ${cols} FROM member_nutrition_plan_restrictions x ${plans}`, [gymId, memberId]);
  const windows: Record<string, { from: string | null; to: string | null }> = {};
  const planOf: Record<string, number> = {};
  for (const x of g as any[]) { windows[`goal|${x.id}`] = { from: x.from_date, to: x.to_date }; planOf[`goal|${x.id}`] = x.plan_id; }
  for (const x of r as any[]) { windows[`restriction|${x.id}`] = { from: x.from_date, to: x.to_date }; planOf[`restriction|${x.id}`] = x.plan_id; }
  return { goalIds: (g as any[]).map((x) => x.id), restrictionIds: (r as any[]).map((x) => x.id), windows, planOf, plans: await planWindows(gymId, memberId) };
}

/**
 * #1580: Today / This Week / This Month meal-completion progress plus the status
 * of each day of the selected date's Monday-first week. Same windows as
 * `/training-progress`; future meals are never in a denominator. `plan_in_week` (#4762)
 * says whether an assignment counted here is in force in that week (Home's donut).
 */
meRouter.get('/nutrition-progress', requireRole('member'), requireFeatureEnabled('nutrition.nutrition_plans'), requireFeatureEnabled('member_web.my_nutrition'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const tz = await gymTimeZone(gymId);
    const today = gymToday(new Date(), tz);
    const q = typeof req.query.date === 'string' ? req.query.date : '';
    if (q && !/^\d{4}-\d{2}-\d{2}$/.test(q)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    const selected = q || today;
    // The Monday week around the selected date and its calendar month (#3331).
    const [monthFrom, monthTo] = calendarMonthRange(selected, today);
    const weekFrom = DateTime.fromISO(selected).minus({ days: 7 }).toISODate() as string;
    const weekTo = DateTime.fromISO(selected).plus({ days: 7 }).toISODate() as string;
    const logsFrom = monthFrom < weekFrom ? monthFrom : weekFrom;
    const logsTo = monthTo > weekTo ? monthTo : weekTo;
    const meals = await planMeals(gymId, memberId);
    const { rows: logs } = await db.query(
      `SELECT meal_id, level, DATE_FORMAT(logged_date, '%Y-%m-%d') AS d FROM nutrition_logs
       WHERE gym_id = ? AND member_id = ? AND logged_date BETWEEN ? AND ?`,
      [gymId, memberId, logsFrom, logsTo],
    );
    const requirements = await planRequirements(gymId, memberId);
    const { rows: reqLogs } = await db.query(
      `SELECT goal_id, restriction_id, level, DATE_FORMAT(logged_date, '%Y-%m-%d') AS d FROM nutrition_requirement_logs
       WHERE gym_id = ? AND member_id = ? AND logged_date BETWEEN ? AND ?`,
      [gymId, memberId, logsFrom, logsTo],
    );
    res.json({
      ...nutritionProgress(meals, (logs as any[]).map((l) => ({ mealId: l.meal_id, date: l.d, level: l.level })), today, selected, requirements,
        (reqLogs as any[]).map((l) => ({
          kind: l.goal_id != null ? 'goal' as const : 'restriction' as const,
          itemId: l.goal_id ?? l.restriction_id, date: l.d, level: l.level,
        }))),
      today,
      plan_in_week: anyPlanInWeek(requirements.plans ?? [], selected),
    });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #1580: the caller's meal completions (the page marks a meal done on a date from these). */
meRouter.get('/nutrition-logs', requireRole('member'), requireFeatureEnabled('nutrition.nutrition_plans'), requireFeatureEnabled('member_web.my_nutrition'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(
      `SELECT id, meal_id, level, DATE_FORMAT(logged_date, '%Y-%m-%d') AS logged_date, created_at
       FROM nutrition_logs WHERE gym_id = ? AND member_id = ? ORDER BY logged_date DESC, id DESC`,
      [gymId, memberId],
    );
    res.json(rows);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/**
 * #1580: mark a scheduled meal done on a date. The meal must be on the caller's
 * own active plan and scheduled that weekday, and the date may not be after the
 * gym's today (the rule is the server's, not the button's). Idempotent: the
 * UNIQUE (member, meal, date) key means a repeated or concurrent request returns
 * the existing record (200) instead of a second one. No delete route, as with
 * workout block logs.
 *
 * #3489: `level` is `done` (Fully Done, the default) or `partial` (Partially
 * Done, half the meal's credit). As for a restriction (#1603), a completion is
 * only ever raised (partial -> done): a repeated or lower request leaves the
 * stored row as it is, so no sequence of taps earns more than a Fully Done.
 */
meRouter.post('/nutrition-logs', requireRole('member'), requireFeatureEnabled('nutrition.nutrition_plans'), requireFeatureEnabled('member_web.my_nutrition'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const mealId = Number(req.body?.meal_id);
  const loggedDate = req.body?.logged_date;
  if (!Number.isInteger(mealId) || mealId <= 0 || typeof loggedDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(loggedDate)
      || !DateTime.fromISO(loggedDate).isValid) {
    return res.status(400).json({ error: 'meal_id and logged_date (YYYY-MM-DD) are required' });
  }
  const level = req.body?.level ?? 'done';
  if (level !== 'done' && level !== 'partial') return res.status(400).json({ error: 'level must be done or partial' });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const meals = await planMeals(gymId, memberId);
    const meal = meals.find((m) => m.id === mealId);
    if (!meal) return res.status(403).json({ error: 'You can only log meals of your own nutrition plan.' });
    if (!isMealScheduledOn(meal, loggedDate)) return res.status(400).json({ error: 'That meal is not scheduled on that date.' });
    const today = gymToday(new Date(), await gymTimeZone(gymId));
    if (!canCompleteOn(loggedDate, today)) return res.status(400).json({ error: 'A future meal cannot be marked as done.' });
    // affectedRows is unreliable for ON DUPLICATE KEY, so "created" is read beforehand (as for requirement logs).
    const existing = await db.query(
      'SELECT id FROM nutrition_logs WHERE gym_id = ? AND member_id = ? AND meal_id = ? AND logged_date = ?',
      [gymId, memberId, mealId, loggedDate],
    );
    await db.query(
      `INSERT INTO nutrition_logs (gym_id, member_id, meal_id, logged_date, level) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE level = IF(level = 'partial' AND VALUES(level) = 'done', 'done', level)`,
      [gymId, memberId, mealId, loggedDate, level],
    );
    const { rows } = await db.query(
      `SELECT id, meal_id, level, DATE_FORMAT(logged_date, '%Y-%m-%d') AS logged_date, created_at
       FROM nutrition_logs WHERE gym_id = ? AND member_id = ? AND meal_id = ? AND logged_date = ?`,
      [gymId, memberId, mealId, loggedDate],
    );
    res.status(existing.rows.length === 0 ? 201 : 200).json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

const REQUIREMENT_LOG_SELECT = `SELECT id, goal_id, restriction_id, level, DATE_FORMAT(logged_date, '%Y-%m-%d') AS logged_date
       FROM nutrition_requirement_logs WHERE gym_id = ? AND member_id = ?`;

/** #1603: the caller's goal / dietary-restriction completions. */
meRouter.get('/nutrition-requirement-logs', requireRole('member'), requireFeatureEnabled('nutrition.nutrition_plans'), requireFeatureEnabled('member_web.my_nutrition'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(`${REQUIREMENT_LOG_SELECT} ORDER BY logged_date DESC, id DESC`, [gymId, memberId]);
    res.json(rows);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/**
 * #1603: mark one of the caller's own plan goals or dietary restrictions done on
 * a date. Body: `{ goal_id | restriction_id, logged_date, level? }`. `level` is
 * `done` (default) or `partial`; `partial` exists for restrictions only. Future
 * dates are refused. A completion is only ever raised (partial -> done): a
 * repeated or lower request leaves the stored row as it is and answers 200.
 */
meRouter.post('/nutrition-requirement-logs', requireRole('member'), requireFeatureEnabled('nutrition.nutrition_plans'), requireFeatureEnabled('member_web.my_nutrition'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const goalId = req.body?.goal_id == null ? null : Number(req.body.goal_id);
  const restrictionId = req.body?.restriction_id == null ? null : Number(req.body.restriction_id);
  const loggedDate = req.body?.logged_date;
  const level = req.body?.level ?? 'done';
  const validId = (v: number | null) => v !== null && Number.isInteger(v) && v > 0;
  if ((goalId === null) === (restrictionId === null)
      || (goalId !== null && !validId(goalId)) || (restrictionId !== null && !validId(restrictionId))
      || typeof loggedDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(loggedDate) || !DateTime.fromISO(loggedDate).isValid
      || (level !== 'done' && level !== 'partial')) {
    return res.status(400).json({ error: 'exactly one of goal_id or restriction_id, logged_date (YYYY-MM-DD) and level (done|partial) are required' });
  }
  if (goalId !== null && level === 'partial') return res.status(400).json({ error: 'A goal can only be marked done.' });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const requirements = await planRequirements(gymId, memberId);
    const owned = goalId !== null ? requirements.goalIds.includes(goalId) : requirements.restrictionIds.includes(restrictionId as number);
    if (!owned) return res.status(403).json({ error: 'You can only log items of your own nutrition plan.' });
    const key = goalId !== null ? `goal|${goalId}` : `restriction|${restrictionId}`;
    if (!inWindow(requirements.windows?.[key], loggedDate)) {
      return res.status(400).json({ error: 'That item is not part of your nutrition plan on that date.' });
    }
    const today = gymToday(new Date(), await gymTimeZone(gymId));
    if (!canCompleteOn(loggedDate, today)) return res.status(400).json({ error: 'A future day cannot be marked as done.' });
    const itemKey = goalId !== null ? `g${goalId}` : `r${restrictionId}`;
    // affectedRows is unreliable for ON DUPLICATE KEY (an unchanged row can still count as 1), so "created" is read beforehand.
    const existing = await db.query(`${REQUIREMENT_LOG_SELECT} AND item_key = ? AND logged_date = ?`, [gymId, memberId, itemKey, loggedDate]);
    await db.query(
      `INSERT INTO nutrition_requirement_logs (gym_id, member_id, goal_id, restriction_id, logged_date, level)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE level = IF(level = 'partial' AND VALUES(level) = 'done', 'done', level),
                               updated_at = IF(level = 'partial' AND VALUES(level) = 'done', CURRENT_TIMESTAMP, updated_at)`,
      [gymId, memberId, goalId, restrictionId, loggedDate, level],
    );
    const { rows } = await db.query(
      `${REQUIREMENT_LOG_SELECT} AND item_key = ? AND logged_date = ?`,
      [gymId, memberId, itemKey, loggedDate],
    );
    res.status(existing.rows.length === 0 ? 201 : 200).json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/**
 * Resolves members.id from TenantContext.
 * For member impersonation (effectiveType === 'member'), effectiveUserId is already members.id.
 * For all other cases, resolves via clerk_user_id.
 */
export async function resolveMemberId(gymId: string, ctx: TenantContext): Promise<number> {
  if (ctx.effectiveType === 'member') {
    const id = Number(ctx.effectiveUserId);
    const { rows } = await db.query(
      'SELECT id FROM members WHERE gym_id = ? AND id = ? AND deleted_at IS NULL',
      [gymId, id],
    );
    if (rows.length === 0) throw Object.assign(new Error('Member profile not found'), { status: 404 });
    return rows[0].id;
  }
  const { rows } = await db.query(
    'SELECT id FROM members WHERE gym_id = ? AND clerk_user_id = ? AND deleted_at IS NULL',
    [gymId, ctx.effectiveUserId],
  );
  if (rows.length === 0) throw Object.assign(new Error('Member profile not found'), { status: 404 });
  return rows[0].id;
}


/** #1370: the gym's zone, for "is this date after today". */
async function gymTimeZone(gymId: string): Promise<string> {
  const { rows } = await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
  return rows[0]?.time_zone ?? 'Europe/Madrid';
}

/**
 * #55: log a performed exercise + its sets. Member can only log against a
 * WorkoutExercise that belongs to one of their own (non-deleted) TrainingPlans.
 */
meRouter.post('/exercise-logs', requireRole('member'), requireFeatureEnabled('training'), requireFeatureEnabled('member_web.my_products'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { logged_date, notes, duration_seconds, skipped, sets } = req.body;
  const standalone_exercise_id = req.body.standalone_exercise_id ?? null;
  // #1916: a log is of a planned exercise or of a standalone one, never both.
  const workout_exercise_id = standalone_exercise_id != null ? null : req.body.workout_exercise_id;
  if ((standalone_exercise_id != null && req.body.workout_exercise_id) || (!workout_exercise_id && standalone_exercise_id == null) || !logged_date) {
    return res.status(400).json({ error: 'logged_date and exactly one of workout_exercise_id or standalone_exercise_id are required' });
  }
  if (sets != null && !Array.isArray(sets)) return res.status(400).json({ error: 'sets must be an array' });
  const badSetCount = setCountError(sets);
  if (badSetCount) return res.status(400).json({ error: badSetCount });
  // #4898: a repeated save (double click, retry after a lost answer) carries the same key and stores nothing twice.
  const entryKey = parseEntryKey(req.body.entry_key);
  if (entryKey === undefined) return res.status(400).json({ error: 'entry_key is not valid' });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    let exerciseId: number;
    let planned: { workoutId: number; numberedDay: number | null } | null = null;
    if (standalone_exercise_id != null) {
      // The log is dated by the standalone exercise's own day.
      const { rows: seRows } = await db.query(
        `SELECT exercise_id, base_exercise_id, DATE_FORMAT(exercise_date, '%Y-%m-%d') AS exercise_date FROM member_standalone_exercises
         WHERE id = ? AND gym_id = ? AND member_id = ?`,
        [standalone_exercise_id, gymId, memberId],
      );
      if (seRows.length === 0) return res.status(403).json({ error: 'You can only log against your own exercises.' });
      if (seRows[0].exercise_date !== String(logged_date).slice(0, 10)) {
        return res.status(400).json({ error: 'logged_date must be the day the exercise was added to' });
      }
      exerciseId = seRows[0].base_exercise_id ?? seRows[0].exercise_id;
    } else {
      const { rows: weRows } = await db.query(
        `SELECT we.exercise_id, we.base_exercise_id, w.id AS workout_id, w.numbered_day FROM workout_exercises we
         JOIN workout_blocks wb ON wb.id = we.workout_block_id
         JOIN workouts w ON w.id = wb.workout_id
         JOIN member_training_plans tp ON tp.id = w.training_plan_id
         WHERE we.id = ? AND we.gym_id = ? AND tp.member_id = ? AND we.deleted_at IS NULL`,
        [workout_exercise_id, gymId, memberId],
      );
      if (weRows.length === 0) return res.status(403).json({ error: 'You can only log against your own training plan.' });
      exerciseId = weRows[0].base_exercise_id ?? weRows[0].exercise_id;
      planned = { workoutId: weRows[0].workout_id, numberedDay: weRows[0].numbered_day ?? null };
    }

    const badMetric = metricValueError(req.body, await configuredMetrics(exerciseId));
    if (badMetric) return res.status(400).json({ error: badMetric });

    let created = true;
    const logId = await db.transaction(async (tx) => {
      if (planned) await assertNumberedWorkoutSelectedTx(tx, { gymId, memberId, ...planned, date: logged_date });
      const { insertId } = await tx.query(
        `INSERT INTO exercise_logs (gym_id, member_id, workout_exercise_id, standalone_exercise_id, exercise_id, base_exercise_id, logged_date, notes, duration_seconds, skipped, entry_key)
         VALUES (?, ?, ?, ?, (SELECT id FROM exercises WHERE id = ? AND gym_id IS NOT NULL), (SELECT id FROM base_exercises WHERE id = ?), ?, ?, ?, ?, ?)`,
        [gymId, memberId, workout_exercise_id ?? null, standalone_exercise_id, exerciseId, exerciseId, logged_date, notes ?? null,
         duration_seconds ?? null, Boolean(skipped), entryKey],
      );
      if (Array.isArray(sets)) {
        // Sets continue the numbering of the exercise's earlier sets that day; a row may hold several (#4720).
        const { rows: prior } = await tx.query(
          `SELECT COALESCE(SUM(s.set_count), 0) AS n FROM exercise_log_sets s JOIN exercise_logs l ON l.id = s.exercise_log_id
           WHERE l.gym_id = ? AND l.member_id = ? AND COALESCE(l.base_exercise_id, l.exercise_id) = ? AND l.logged_date = ? AND l.id <> ?`,
          [gymId, memberId, exerciseId, logged_date, insertId],
        );
        await insertLogSetsTx(tx, gymId, insertId, sets, Number(prior[0]?.n ?? 0));
      }
      return insertId;
    }).catch(async (err) => {
      if (!isDuplicateEntryKey(err)) throw err;
      created = false;
      const { rows } = await db.query('SELECT id FROM exercise_logs WHERE gym_id = ? AND member_id = ? AND entry_key = ?', [gymId, memberId, entryKey]);
      return rows[0].id;
    });
    const { rows } = await db.query(
      `SELECT el.*, COALESCE(el.base_exercise_id, el.exercise_id) AS exercise_id, ${logSetsSql('el')}
       FROM exercise_logs el WHERE el.id = ?`,
      [logId],
    );
    res.status(created ? 201 : 200).json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #55: member edits their own log (ownership-checked). No DELETE route. */
meRouter.put('/exercise-logs/:id', requireRole('member'), requireFeatureEnabled('training'), requireFeatureEnabled('member_web.my_products'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { notes, duration_seconds, skipped, sets } = req.body;
  if (sets != null && !Array.isArray(sets)) return res.status(400).json({ error: 'sets must be an array' });
  const badSetCount = setCountError(sets);
  if (badSetCount) return res.status(400).json({ error: badSetCount });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows: own } = await db.query(
      'SELECT COALESCE(base_exercise_id, exercise_id) AS exercise_id FROM exercise_logs WHERE id = ? AND gym_id = ? AND member_id = ?',
      [req.params.id, gymId, memberId],
    );
    if (!own[0]) return res.status(404).json({ error: 'Log not found' });
    const badMetric = metricValueError(req.body, await configuredMetrics(Number(own[0].exercise_id)));
    if (badMetric) return res.status(400).json({ error: badMetric });
    await db.transaction(async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE exercise_logs SET
          notes = IF(?, ?, notes), duration_seconds = IF(?, ?, duration_seconds), skipped = COALESCE(?, skipped),
          modified_at = UTC_TIMESTAMP(), modified_by_member_id = ?
         WHERE id = ? AND gym_id = ? AND member_id = ?`,
        ['notes' in req.body ? 1 : 0, notes ?? null, 'duration_seconds' in req.body ? 1 : 0, duration_seconds ?? null,
         skipped ?? null, memberId, req.params.id, gymId, memberId],
      );
      if (rowCount === 0) throw Object.assign(new Error('Log not found'), { status: 404 });
      if (Array.isArray(sets)) {
        await tx.query('DELETE FROM exercise_log_sets WHERE exercise_log_id = ? AND gym_id = ?', [req.params.id, gymId]);
        await insertLogSetsTx(tx, gymId, Number(req.params.id), sets);
      }
    });
    const { rows } = await db.query(
      `SELECT el.*, COALESCE(el.base_exercise_id, el.exercise_id) AS exercise_id, ${logSetsSql('el')}
       FROM exercise_logs el WHERE el.id = ?`,
      [req.params.id],
    );
    res.json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/**
 * #4898: what the Members App needs to open an exercise's entry form: the metrics the exercise is
 * configured to record, the member's last session of that exercise strictly before the training
 * date (null when there is none), and what they already recorded of it on that date. `date`
 * defaults to the gym's today.
 */
meRouter.get('/exercise-logs/entry-form', requireRole('member'), requireFeatureEnabled('training'), requireFeatureEnabled('member_web.my_products'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const exerciseId = Number(req.query.exercise);
  if (!Number.isInteger(exerciseId) || exerciseId < 1) return res.status(400).json({ error: 'exercise is required' });
  const asked = parseNutritionPlanDate(req.query.date);
  if (asked === null) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows: known } = await db.query(
      'SELECT id FROM exercise_catalogue WHERE id = ? AND (gym_id = ? OR gym_id IS NULL)', [exerciseId, gymId],
    );
    if (!known[0]) return res.status(404).json({ error: 'Exercise not found' });
    const date = asked ?? gymToday(new Date(), await gymTimeZone(gymId));
    // A skipped log is not a session (#1224).
    const mine = 'el.gym_id = ? AND el.member_id = ? AND COALESCE(el.base_exercise_id, el.exercise_id) = ? AND el.skipped = 0';
    const { rows: logs } = await db.query(
      `SELECT ${LOG_SELECT} FROM exercise_logs el
       WHERE ${mine} AND (el.logged_date = ?
          OR el.logged_date = (SELECT MAX(el.logged_date) FROM exercise_logs el WHERE ${mine} AND el.logged_date < ?))
       ORDER BY el.id`,
      [gymId, memberId, exerciseId, date, gymId, memberId, exerciseId, date],
    );
    const read = logs.map(toLog);
    const earlier = read.filter((l) => l.logged_date < date);
    res.json({
      exercise_id: exerciseId,
      recorded_metrics: recordedMetrics(await configuredMetrics(exerciseId)),
      last_session: earlier.length > 0 ? { logged_date: earlier[0].logged_date, entries: sessionEntries(earlier) } : null,
      day_entries: sessionEntries(read.filter((l) => l.logged_date === date)),
    });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #55: history for progress charts — filter by exercise id. */
meRouter.get('/exercise-logs', requireRole('member'), requireFeatureEnabled('training'), requireFeatureEnabled('member_web.my_products'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const exerciseId = req.query.exercise as string | undefined;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const params: any[] = [gymId, memberId];
    // #967: the member reads an exercise's name in their own language.
    let sql = `SELECT el.*, COALESCE(el.base_exercise_id, el.exercise_id) AS exercise_id, ${localizedExerciseNameExpr('e', getRequestLocale(req))},
                      ${logSetsSql('el')}
               FROM exercise_logs el JOIN exercise_catalogue e ON e.id = COALESCE(el.base_exercise_id, el.exercise_id)
               WHERE el.gym_id = ? AND el.member_id = ?`;
    if (exerciseId) { sql += ' AND COALESCE(el.base_exercise_id, el.exercise_id) = ?'; params.push(exerciseId); }
    sql += ' ORDER BY el.logged_date DESC, el.id DESC';
    // #1297: an optional page size. Validated as an integer and written into the
    // statement — a bound LIMIT is refused by the prepared-statement protocol.
    if (req.query.limit !== undefined) {
      const limit = Number(req.query.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        return res.status(400).json({ error: 'limit must be an integer between 1 and 100' });
      }
      sql += ` LIMIT ${limit}`;
    }
    const { rows } = await db.query(sql, params);
    res.json(rows);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/**
 * #55: log completion of a workout block.
 *
 * #1009: there is no result *type* here. Migration 074 (#154) moved it from the
 * block down to the exercise instance, so this handler's pre-insert SELECT —
 * which read `wb.result_type` to snapshot it — answered `Unknown column
 * 'wb.result_type' in 'field list'` and every member's "mark done" was a 500.
 * The SELECT survives as what it always also was: the ownership probe behind
 * the 403 below. Migration 209 dropped `workout_block_logs.result_type` rather
 * than re-vocabularying it, because nothing read it (see that migration).
 * `result_value` stays free text the member typed for the block; typed,
 * per-set results are the exercise instance's, in `exercise_logs`.
 */
meRouter.post('/workout-block-logs', requireRole('member'), requireFeatureEnabled('training'), requireFeatureEnabled('member_web.my_products'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { workout_block_id, logged_date, started_at, finished_at, result_value, notes } = req.body;
  if (!workout_block_id || !logged_date) {
    return res.status(400).json({ error: 'workout_block_id and logged_date are required' });
  }
  const level = parseBlockLevelInput(req.body.level);
  if (level !== 'done' && level !== 'partial') return res.status(400).json({ error: level });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows: blockRows } = await db.query(
      `SELECT wb.result_unit, w.id AS workout_id, w.numbered_day FROM workout_blocks wb
       JOIN workouts w ON w.id = wb.workout_id
       JOIN member_training_plans tp ON tp.id = w.training_plan_id
       WHERE wb.id = ? AND wb.gym_id = ? AND tp.member_id = ? AND wb.deleted_at IS NULL`,
      [workout_block_id, gymId, memberId],
    );
    if (blockRows.length === 0) return res.status(403).json({ error: 'You can only log against your own training plan.' });

    // #1232: the result is judged against the block's configured unit, and
    // that unit is snapshotted onto the log beside the value.
    const result = parseBlockLogResult(blockRows[0].result_unit ?? null, result_value);
    if (typeof result === 'string') return res.status(400).json({ error: result });
    const unit = result.value === null ? null : (blockRows[0].result_unit ?? null);

    // #3494: one completion per block and date. A block already logged that
    // date is moved to the level chosen (Fully Done ↔ Partially Done) rather
    // than logged again, so a repeated click awards nothing more and switching
    // replaces the contribution; a result is kept unless a new one is typed.
    const outcome = await db.transaction(async (tx) => {
      await assertNumberedWorkoutSelectedTx(tx, {
        gymId, memberId, workoutId: blockRows[0].workout_id, numberedDay: blockRows[0].numbered_day ?? null, date: logged_date,
      });
      const { rows: existing } = await tx.query(
        `SELECT id FROM workout_block_logs
         WHERE gym_id = ? AND member_id = ? AND workout_block_id = ? AND logged_date = ?
         ORDER BY id DESC FOR UPDATE`,
        [gymId, memberId, workout_block_id, logged_date],
      );
      if (existing.length > 0) {
        const keepResult = result.value === null;
        await tx.query(
          `UPDATE workout_block_logs SET level = ?, modified_at = UTC_TIMESTAMP(), modified_by_member_id = ?
           WHERE gym_id = ? AND member_id = ? AND workout_block_id = ? AND logged_date = ?`,
          [level, memberId, gymId, memberId, workout_block_id, logged_date],
        );
        if (!keepResult) {
          await tx.query(
            'UPDATE workout_block_logs SET result_value = ?, result_unit = ? WHERE id = ?',
            [result.value, unit, existing[0].id],
          );
        }
        const { rows } = await tx.query('SELECT * FROM workout_block_logs WHERE id = ?', [existing[0].id]);
        return { status: 200, row: rows[0] };
      }
      const { insertId } = await tx.query(
        `INSERT INTO workout_block_logs (gym_id, member_id, workout_block_id, logged_date, level, started_at, finished_at, result_value, result_unit, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [gymId, memberId, workout_block_id, logged_date, level, started_at ?? null, finished_at ?? null,
         result.value, unit, notes ?? null],
      );
      const { rows } = await tx.query('SELECT * FROM workout_block_logs WHERE id = ?', [insertId]);
      return { status: 201, row: rows[0] };
    });
    res.status(outcome.status).json(outcome.row);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #55: member edits their own block log (ownership-checked). No DELETE route. */
meRouter.put('/workout-block-logs/:id', requireRole('member'), requireFeatureEnabled('training'), requireFeatureEnabled('member_web.my_products'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { started_at, finished_at, result_value, notes } = req.body;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    // #1232: a supplied result is judged against the block's *current* unit
    // and re-snapshots it; an omitted one leaves value and unit as recorded.
    let resultValue: string | null = null;
    let resultUnit: string | null = null;
    if ('result_value' in req.body) {
      const { rows: unitRows } = await db.query(
        `SELECT wb.result_unit FROM workout_block_logs wbl
         JOIN workout_blocks wb ON wb.id = wbl.workout_block_id
         WHERE wbl.id = ? AND wbl.gym_id = ? AND wbl.member_id = ?`,
        [req.params.id, gymId, memberId],
      );
      if (unitRows.length === 0) return res.status(404).json({ error: 'Log not found' });
      const result = parseBlockLogResult(unitRows[0].result_unit ?? null, result_value);
      if (typeof result === 'string') return res.status(400).json({ error: result });
      resultValue = result.value;
      resultUnit = result.value === null ? null : (unitRows[0].result_unit ?? null);
    }
    const { rowCount } = await db.query(
      `UPDATE workout_block_logs SET
        started_at = IF(?, ?, started_at), finished_at = IF(?, ?, finished_at),
        result_value = IF(?, ?, result_value), result_unit = IF(?, ?, result_unit), notes = IF(?, ?, notes),
        modified_at = UTC_TIMESTAMP(), modified_by_member_id = ?
       WHERE id = ? AND gym_id = ? AND member_id = ?`,
      ['started_at' in req.body ? 1 : 0, started_at ?? null,
       'finished_at' in req.body ? 1 : 0, finished_at ?? null,
       'result_value' in req.body ? 1 : 0, resultValue,
       'result_value' in req.body ? 1 : 0, resultUnit,
       'notes' in req.body ? 1 : 0, notes ?? null,
       memberId, req.params.id, gymId, memberId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Log not found' });
    const { rows } = await db.query('SELECT * FROM workout_block_logs WHERE id = ?', [req.params.id]);
    res.json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #55: history list. */
meRouter.get('/workout-block-logs', requireRole('member'), requireFeatureEnabled('training'), requireFeatureEnabled('member_web.my_products'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(
      'SELECT * FROM workout_block_logs WHERE gym_id = ? AND member_id = ? ORDER BY logged_date DESC, id DESC',
      [gymId, memberId],
    );
    res.json(rows);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** P4.5: names of promotions applied to the caller's current membership, if any. */
meRouter.get('/promotions', requireRole('member'), requireFeatureEnabled('member_web.my_membership'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(
      // #2125 M6b-15: the member's assignments come from `plan_snapshots` (each one's current snapshot).
      // #3026 stage 3b: the applied Promotions are the current plan snapshot's own rows.
      `SELECT p.id, p.name, p.description
       FROM ${OWNED_ASSIGNMENTS_FROM_SQL}
       JOIN plan_promotion_snapshots pps
         ON pps.plan_snapshot_id = ${promotionHolderSql('pa.id')} AND pps.gym_id = pa.gym_id
       JOIN promotions p ON p.id = pps.promotion_id
       WHERE pa.gym_id = ? AND pa.member_id = ? AND pa.anchor_plan_snapshot_id IS NOT NULL
         AND ${OWNED_ASSIGNMENT_IS_CURRENT_SQL}
         AND pps.status = 'applied' AND pa.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL})
       ORDER BY pps.applied_at DESC`,
      [gymId, memberId],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

/**
 * The Member's own view of their Assigned Plan's benefits (#635 stage 10).
 *
 * One line per Product the assignment carries, at the quantity, frequency
 * and **price it was agreed at** — `loadPlanBenefitsForSimulation` resolves the
 * assignment's own `user_membership_{oneoff,session,periodical}` rows and only
 * falls back to the Plan's live sections for an assignment that captured no
 * snapshot at all (§13/§14), which is the same rule the Billing Simulation and
 * the nightly run follow. Ordered one-off → session → period, then by name, so
 * the Member reads the sections in the order every staff surface lists them.
 */
const MEMBER_BENEFIT_ORDER: Record<ProductBenefitCategory, number> = {
  oneoff: 0, session: 1, periodical: 2,
};

export interface MemberMembershipBenefit {
  category: ProductBenefitCategory;
  product_id: number;
  name: string;
  quantity: number;
  billing_frequency: string | null;
  unit_price: number;
}

async function loadMembershipBenefits(
  gymId: string,
  assignment: { id: number; membership_plan_id: number | null; has_billing_snapshot: number },
): Promise<MemberMembershipBenefit[]> {
  const byAssignment = await loadPlanBenefitsForSimulation(gymId, [{
    id: assignment.id,
    membershipPlanId: assignment.membership_plan_id,
    hasBillingSnapshot: Number(assignment.has_billing_snapshot) === 1,
  }]);
  return (byAssignment.get(assignment.id) ?? [])
    .map((b) => ({
      category: b.category,
      product_id: b.productId,
      name: b.name,
      quantity: b.quantity,
      billing_frequency: b.billingFrequency,
      unit_price: b.unitPrice,
    }))
    .sort((a, b) => (MEMBER_BENEFIT_ORDER[a.category] - MEMBER_BENEFIT_ORDER[b.category])
      || a.name.localeCompare(b.name));
}

// P1.8: current membership (single record) with plan + benefits inline. Returns
// { membership: {...} | null } — null when the member has none, so the client
// can render an empty state without treating 404 as an error.
//
// #635 stage 10: everything commercial here is the assignment's own snapshot —
// its frozen billing cadence (ASSIGNMENT_CADENCE) and its frozen benefit rows —
// so a Plan repriced, re-cadenced or given new benefits after the Member signed
// up cannot move what this page shows them (§13/§14).
meRouter.get('/membership', requireRole('member'), requireFeatureEnabled('member_web.my_membership'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    // #4309 stage 2: one member's plan history (current, other live, past), read for the caller
    // and, for a family Viewer, for the Family Owner, whose past plans are listed read-only too.
    const planHistoryOf = async (subjectId: number) => {
      const { rows: mshipsRaw } = await db.query(
        `SELECT um.id, um.member_id, um.membership_plan_id,
                ${assignmentConfig('base_price')} AS base_price, ${assignmentConfig('discount_reason')} AS discount_reason, ${assignmentConfig('discount_expires_at')} AS discount_expires_at,
                um.starts_at, um.ends_at, um.status, um.created_at,
                ${LIFECYCLE_STATUS_SQL} AS lifecycle_status,
                ${assignmentConfig('membership_fee_price')} AS membership_fee_price,
                ${assignmentConfig('free_periods')} AS free_periods, ${assignmentConfig('paid_periods')} AS paid_periods, ${assignmentConfig('bonus_periods')} AS bonus_periods, ${assignmentConfig('pay_beforehand_periods')} AS pay_beforehand_periods,
                ${assignmentConfig('personal_fee_benefit_action')} AS personal_fee_benefit_action, ${assignmentConfig('personal_fee_benefit_value')} AS personal_fee_benefit_value,
                p.free_periods AS plan_free_periods,
                p.paid_periods AS plan_paid_periods,
                p.bonus_periods AS plan_bonus_periods,
                p.pay_beforehand_periods AS plan_pay_beforehand_periods,
                ${planNameSql('p')} AS plan_name, ${planDescriptionSql('p')} AS plan_description, um.current_plan_snapshot_id,
                ${ASSIGNMENT_CADENCE.interval()} AS billing_interval,
                ${ASSIGNMENT_CADENCE.unit()} AS billing_unit,
                ${ASSIGNMENT_AUTO_RENEW()} AS duration_repeats,
    ${ASSIGNMENT_ENDS_AFTER_CYCLE()} AS duration_ends_after_cycle,
                um.closed_at,
                (${assignmentConfig('free_periods')} IS NOT NULL OR ${assignmentConfig('paid_periods')} IS NOT NULL OR ${assignmentConfig('pay_beforehand_periods')} IS NOT NULL
                 OR ${assignmentConfig('bonus_periods')} IS NOT NULL OR cfg.recurring_billing_interval IS NOT NULL
                 OR cfg.recurring_billing_unit IS NOT NULL OR ${assignmentConfig('membership_fee_price')} IS NOT NULL
                ) AS has_billing_snapshot
         FROM ${OWNED_ASSIGNMENT_ROWS_SQL} um${ASSIGNMENT_CONFIG_JOIN()}
         LEFT JOIN membership_plans p ON p.id = um.membership_plan_id
         LEFT JOIN billing_policies bp ON bp.membership_plan_id = um.membership_plan_id AND bp.gym_id = um.gym_id
         WHERE TRUE
         ${MEMBER_CURRENT_ASSIGNMENT_FILTER}
         ${MEMBER_CURRENT_ASSIGNMENT_ORDER}
         LIMIT ${MEMBER_PLAN_HISTORY_LIMIT}`,
        [gymId, subjectId],
      );
      // #3985: each plan's Name and Description as its snapshot froze them, in the member's language.
      const mships = await localizeSnapshotPlanNames(mshipsRaw as any[]);
      // #1122 §7 — the member's own plan history, which is the tail of that one
      // ordering rather than a second read with a rule of its own: the row the
      // card above is about can then never also appear in the history under it.
      // The limit is a declared constant written into the statement, never a bound
      // parameter — `db.query` is a prepared statement and MySQL refuses `LIMIT ?`.
      const { current, also_live: liveOthers, past: assignmentHistory } = splitMemberPlanHistory(mships as any[]);
      // #2747 stage 2: a plan the member chose and then cancelled while it awaited
      // its first payment never had an assignment, so the history above cannot
      // see it; it reads as that plan of the kept `cancelled` Product Set instead,
      // one row per plan (#4881 stage 3).
      const { rows: cancelledSetRowsRaw } = await db.query<any>(
        `SELECT ps.id, cps.id AS plan_snapshot_id, cps.membership_plan_id, ${planNameSql('mp')} AS plan_name,
                COALESCE(cps.starts_at, ps.starts_at) AS starts_at, ps.cancelled_at
           FROM product_sets ps
           ${CANCELLED_PLANS_JOIN_SQL}
           LEFT JOIN membership_plans mp ON mp.id = cps.membership_plan_id
          WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ${CANCELLED_PLANS_SQL}
          ORDER BY ps.id DESC, cpj.id
          LIMIT ${MEMBER_PLAN_HISTORY_LIMIT}`,
        [gymId, subjectId],
      );
      const cancelledSetRows = await localizeSnapshotPlanNames(cancelledSetRowsRaw as any[], { snapshotKey: 'plan_snapshot_id' });
      // #2779: each past plan carries the Product lines and Promotions it was agreed
      // with, read from its snapshots only (`attachPastPlanDetails()`).
      const past_memberships = await attachPastPlanDetails(gymId, withCancelledPlanSets(assignmentHistory, cancelledSetRows));
      return { current, liveOthers, past_memberships };
    };
    const { current, liveOthers, past_memberships: ownPast } = await planHistoryOf(memberId);
    const viewOwnerId = await familyViewOwnerId(db, gymId, memberId);
    const past_memberships = viewOwnerId == null ? ownPast
      : [...ownPast, ...(await planHistoryOf(viewOwnerId)).past_memberships];
    // #2660: the member's Draft assignments are listed beside their live plans
    // under the Admin's own status (`in_cart`), never as the member's plan — the
    // ordering and filter above still decide `membership` without them.
    const { rows: draftRowsRaw } = await db.query<any>(
      `SELECT um.id, um.membership_plan_id, ${planNameSql('p')} AS plan_name, um.status, um.current_plan_snapshot_id,
              ${LIFECYCLE_STATUS_SQL} AS lifecycle_status,
              um.starts_at, um.ends_at, um.closed_at
         FROM ${OWNED_ASSIGNMENT_ROWS_SQL} um
         LEFT JOIN membership_plans p ON p.id = um.membership_plan_id
        WHERE um.status = 'in_cart'
        ORDER BY um.starts_at DESC, um.id DESC
        LIMIT ${MEMBER_PLAN_HISTORY_LIMIT}`,
      [gymId, memberId],
    );
    const draftRows = await localizeSnapshotPlanNames(draftRowsRaw as any[]);
    const also_live = [...liveOthers, ...draftRows.map(toMemberPastPlan)];
    // #1108 stage 2 / #1122: a plan awaiting its first payment is not the
    // member's plan (it is filtered out above), but it is what *Pay now* is
    // for, so the page is told about it beside the current one.
    const { rows: pendingRowsRaw } = await db.query<any>(
      `SELECT um.id, um.starts_at, ${planNameSql('mp')} AS plan_name, um.current_plan_snapshot_id,
              ${ASSIGNMENT_CADENCE.interval()} AS billing_interval,
              ${ASSIGNMENT_CADENCE.unit()} AS billing_unit
         FROM ${OWNED_ASSIGNMENT_ROWS_SQL} um${ASSIGNMENT_CONFIG_JOIN()}
         LEFT JOIN membership_plans mp ON mp.id = um.membership_plan_id
         LEFT JOIN billing_policies bp ON bp.membership_plan_id = um.membership_plan_id AND bp.gym_id = um.gym_id
        WHERE um.status = 'pending_payment'
        ORDER BY um.id DESC LIMIT 1`,
      [gymId, memberId],
    );
    const pendingRows = await localizeSnapshotPlanNames(pendingRowsRaw as any[]);
    let pending_membership = pendingRows[0]
      ? {
          ...pendingRows[0],
          starts_at: toDateOnly(pendingRows[0].starts_at),
          membership_fee: await currentMembershipFee(gymId, Number(pendingRows[0].id)),
          billing_interval: pendingRows[0].billing_interval != null ? Number(pendingRows[0].billing_interval) : null,
          billing_unit: pendingRows[0].billing_unit ?? null,
          product_set_id: null as number | null,
        }
      : null;
    if (pending_membership) {
      // #3286: the Pending Payment Product Set this assignment's checkout belongs to,
      // so the Home's banner can stand aside for the cart card that already pays it.
      const { rows: ownSet } = await db.query<any>(
        `SELECT ps.id FROM product_sets ps
          WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'pending_payment'
            AND EXISTS (SELECT 1 FROM product_set_plan_snapshots pmj
                          JOIN plan_snapshots pms ON pms.id = pmj.plan_snapshot_id
                         WHERE pmj.product_set_id = ps.id AND pms.anchor_plan_snapshot_id = ?)
          ORDER BY ps.id DESC LIMIT 1`,
        [gymId, memberId, Number(pending_membership.id)],
      );
      pending_membership.product_set_id = ownSet[0] ? Number(ownSet[0].id) : null;
    }
    if (!pending_membership) {
      // #1325 PR 3a: a Pending Payment ProductSet is the same thing to the
      // member — a plan saved and awaiting its first payment — and its figure is
      // the initial obligation Save & Pay already wrote.
      const { rows: setRows } = await db.query<any>(
        `SELECT ps.id, ps.starts_at, ps.previous_product_set_id,
                (SELECT be.amount FROM billing_events be
                  WHERE be.product_set_id = ps.id AND be.event_type = 'payment_recorded' AND be.cancelled_at IS NULL
                  ORDER BY be.id DESC LIMIT 1) AS fee
           FROM product_sets ps
          WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'pending_payment'
          ORDER BY ps.id DESC LIMIT 1`,
        [gymId, memberId],
      );
      // #4881 stage 3: the payment is for every plan of the version, so it is named after all of them,
      // and states a cadence only when they share one.
      const { rows: planRowsRaw } = setRows[0] ? await db.query<any>(
        `SELECT pss.id AS plan_snapshot_id, pss.membership_plan_id, ${planNameSql('mp')} AS plan_name,
                COALESCE(pss.recurring_billing_interval, bp.recurring_billing_interval) AS billing_interval,
                COALESCE(pss.recurring_billing_unit, bp.recurring_billing_unit) AS billing_unit
           FROM product_set_plan_snapshots psj
           JOIN plan_snapshots pss ON pss.id = psj.plan_snapshot_id AND pss.gym_id = ?
           LEFT JOIN membership_plans mp ON mp.id = pss.membership_plan_id
           LEFT JOIN billing_policies bp ON bp.membership_plan_id = pss.membership_plan_id AND bp.gym_id = pss.gym_id
          WHERE psj.product_set_id = ? AND psj.entitlement_only = 0
          ORDER BY psj.id`,
        [gymId, Number(setRows[0].id)],
      ) : { rows: [] };
      const planRows = await localizeSnapshotPlanNames(planRowsRaw as any[], { snapshotKey: 'plan_snapshot_id' });
      const planNames = planRows.map((p: any) => p.plan_name).filter((n: any): n is string => !!n);
      const cadences = new Set(planRows.map((p: any) => `${p.billing_interval ?? ''}|${p.billing_unit ?? ''}`));
      const cadence = cadences.size === 1 ? planRows[0] : null;
      if (setRows[0]) {
        pending_membership = {
          id: Number(setRows[0].id), starts_at: toDateOnly(setRows[0].starts_at),
          plan_name: planNames.length > 0 ? planNames.join(', ') : null,
          // #4121: a version staff handed to the Members App has no initial event until the member's
          // Pay; its figure is the one that Pay will charge (`commitCharge()`).
          membership_fee: setRows[0].fee != null
            ? Number(setRows[0].fee)
            : (await commitCharge(gymId, setRows[0])).charge?.amount ?? null,
          billing_interval: cadence?.billing_interval != null ? Number(cadence.billing_interval) : null,
          billing_unit: cadence?.billing_unit ?? null,
          product_set_id: Number(setRows[0].id),
        } as any;
      }
    }
    // #1197: the dashboard card's "N active products" — the member's own
    // active purchases (#1121 stage 2), nothing else. #2126 stage 3: read from the Product
    // snapshot tables (a purchase is in exactly one of the two), not the purchase record.
    const { rows: activeProductRows } = await db.query(
      `SELECT (SELECT COUNT(*) FROM product_session_snapshots WHERE gym_id = ? AND member_id = ? AND status = 'active')
            + (SELECT COUNT(*) FROM product_oneoff_snapshots WHERE gym_id = ? AND member_id = ? AND status = 'active') AS n`,
      [gymId, memberId, gymId, memberId],
    );
    const active_products_count = Number(activeProductRows[0]?.n ?? 0);
    // #1781: the card's session total — the staff Professional Services wallet's
    // own balances (`resolveMemberProfessionalServices`) over the services the
    // gym has switched on, so the two screens cannot disagree.
    const { rows: activeServiceRows } = await db.query(
      `SELECT professional_service_id FROM gym_professional_services WHERE gym_id = ? AND status = 'active'`,
      [gymId],
    );
    const activeServiceIds = new Set(activeServiceRows.map((r: any) => Number(r.professional_service_id)));
    const professional_service_sessions = (await resolveMemberProfessionalServices(gymId, memberId))
      .filter((b) => activeServiceIds.has(b.professional_service_id))
      .reduce((sum, b) => sum + b.sessions, 0);
    // #2770: whether this member may add Plans and Products (the Family Owner); the
    // add routes refuse anyone else, this only lets the app hide the actions.
    const can_add_plans_and_products = await memberMayAddPlansAndProducts(db, gymId, memberId);
    // #4645 stage 3: every Member sees the Payments and Purchases tabs — they always read their own
    // records there. A Viewer reads the Family Owner's too, from the start of their open grant:
    // `payments_owner_name` names the owner and `payments_viewer_since` the grant's start (both
    // null for anyone else), so the tabs can say so. The reads decide on their own.
    const financialScope = await memberFinancialReadScope(db, gymId, memberId);
    const can_view_payments = true;
    const payments_owner_name = financialScope.viewerOf
      ? ((await db.query<{ name: string }>('SELECT name FROM members WHERE id = ? AND gym_id = ?', [financialScope.viewerOf.ownerMemberId, gymId])).rows[0]?.name ?? null)
      : null;
    const payments_viewer_since = financialScope.viewerOf ? financialScope.viewerOf.since.toISOString() : null;
    if (!current) return res.json({ membership: null, other_memberships: also_live, past_memberships, pending_membership, active_products_count, professional_service_sessions, can_add_plans_and_products, can_view_payments, payments_owner_name, payments_viewer_since });

    // #1325: the next billing date (and so the upcoming payments below) of a plan
    // a ProductSet bills is read off its ledger, not the legacy column.
    const um = (await withDerivedBilling(gymId, [current as any]))[0] as typeof current;
    // The assignment's own benefit rows, never the Plan's live sections — the
    // loader falls back to those only for an assignment that captured nothing.
    // (Until stage 10 this read `membership_plan_benefits`, P1.4's plan-keyed
    // benefit vocabulary, which no code has written since and migration 184
    // drops.)
    const benefits = await loadMembershipBenefits(gymId, um);

    // #635 stage 12 — each upcoming charge is priced on its own date by the same
    // resolver the nightly run uses, so what this page promises the Member is
    // what the run will take: a cycle inside the contract's Free Period or Bonus
    // Duration shows €0, and an applied Promotion's Membership Fee Benefit stops
    // discounting once the Promotion's own Free/Paid/Bonus timeline ends.
    const feeContext = {
      startsAt: toDateOnly(um.starts_at),
      // #892 — those counts are periods of this assignment's own Billing
      // Frequency (`ASSIGNMENT_CADENCE`, already selected above), so the Member
      // is shown the same free window the nightly run will honour.
      planDuration: (() => {
        const cadence = toPlanDurationCadence(um.billing_interval, um.billing_unit);
        // #1130 — and whether that cycle repeats, from the assignment's own
        // frozen flag, so the Member reads the same renewal the run will bill.
        const repeats = um.duration_repeats;
        return Number(um.has_billing_snapshot) === 1
          ? toPlanDuration(
              um.free_periods, um.paid_periods, um.bonus_periods, um.pay_beforehand_periods, cadence, repeats,
              um.duration_ends_after_cycle,
            )
          : toPlanDuration(
              um.plan_free_periods, um.plan_paid_periods, um.plan_bonus_periods, um.plan_pay_beforehand_periods,
              cadence, repeats, um.duration_ends_after_cycle,
            );
      })(),
      // #772 — the Personal Membership Fee Benefit discounts every cycle this
      // page shows, including the ones after the Promotion has ended, because
      // that is what the nightly run will charge.
      personalFeeBenefit: toPersonalFeeBenefit(um.personal_fee_benefit_action, um.personal_fee_benefit_value),
      promotions: (await loadPromotionApplications(gymId, um.id)).filter((a) => a.status === 'applied'),
    };
    // The regular fee every cycle is priced from: the assignment's own frozen
    // number (§13), else its Plan's price window — `regularMembershipFee()`, the
    // one chain the nightly run and the Billing Simulation resolve, so the Member
    // cannot be shown a fee the run would not charge. Since #635 stage 15 there is
    // no stored agreed price behind it: an assignment that chain cannot price is
    // shown no upcoming charges rather than a number nobody agreed.
    const regularFee = await regularMembershipFee(gymId, um, toDateOnly(um.starts_at));
    const membership_fee = regularFee != null
      ? Math.round(Math.max(0, resolveMembershipFee(regularFee, currentCycleDate(um), feeContext).amount) * 100) / 100
      : null;
    // #1325 PR 3c: the next charge is the ProductSet's next scheduled event.
    const derivedNext = (await loadDerivedBilling(gymId, [Number(um.id)])).get(Number(um.id))?.next_billing_date ?? null;
    const upcoming_payments = computeUpcomingPayments(
      derivedNext,
      um.billing_interval,
      um.billing_unit,
      regularFee != null
        ? (date) => resolveMembershipFee(regularFee, date, feeContext).amount
        : null,
    );

    // The period counts and `has_billing_snapshot` only decide the resolution
    // above — they are not part of the contract the Member app reads.
    const {
      has_billing_snapshot, membership_fee_price,
      free_periods, paid_periods, bonus_periods, pay_beforehand_periods,
      plan_free_periods, plan_paid_periods, plan_bonus_periods, plan_pay_beforehand_periods,
      personal_fee_benefit_action, personal_fee_benefit_value,
      closed_at,
      ...membership
    } = um as any;
    res.json({
      membership: { ...membership, membership_fee, benefits, upcoming_payments },
      // #2125: the member's other live plans — `membership` stays the first, for compatibility.
      other_memberships: also_live,
      past_memberships,
      pending_membership,
      active_products_count,
      professional_service_sessions,
      can_add_plans_and_products,
      can_view_payments,
      payments_owner_name,
      payments_viewer_since,
    });
  } catch (err) {
    next(err);
  }
});


/** #194: member's in-app notifications, newest first. */
meRouter.get('/notifications', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? 50), 10) || 50, 1), 100);
    const offset = Math.max(parseInt(String(req.query.offset ?? 0), 10) || 0, 0);
    const { rows } = await db.query(
      `SELECT mn.id, mn.type, mn.entity_type, mn.entity_id, mn.payload, mn.read_at, mn.created_at
       FROM member_notifications mn
       WHERE mn.gym_id = ? AND mn.member_id = ? AND ${ACTIVE_REMINDER_ONLY_SQL} AND ${ALERT_WINDOW_SQL}
       ORDER BY mn.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
      [gymId, memberId],
    );
    const { rows: countRows } = await db.query(
      `SELECT COUNT(*) AS unread FROM member_notifications mn WHERE mn.gym_id = ? AND mn.member_id = ? AND mn.read_at IS NULL AND ${ACTIVE_REMINDER_ONLY_SQL} AND ${ALERT_WINDOW_SQL}`,
      [gymId, memberId],
    );
    // #3803: a staff-sent alert carries its sender — the first name stored in
    // the payload and that Staff member's current thumbnail (null when the
    // payload names no Staff record, which the app draws as the avatar fallback).
    const payloadOf = (r: any): any => {
      if (typeof r.payload !== 'string') return r.payload;
      try { return JSON.parse(r.payload); } catch { return null; }
    };
    const senderImages = await loadSenderImages(
      gymId,
      rows.filter((r: any) => notificationCategory(r.type) === 'staff')
        .map((r: any) => payloadSenderStaffId(payloadOf(r)))
        .filter((id: number | null): id is number => id !== null),
    );
    // #1391: Staff vs Auto is derived from the type, never stored.
    res.json({
      items: rows.map((r: any) => {
        const category = notificationCategory(r.type);
        if (category !== 'staff') return { ...r, category, sender: null };
        const payload = payloadOf(r);
        const staffId = payloadSenderStaffId(payload);
        const image = staffId ? senderImages.get(staffId) : undefined;
        const sender: AlertSender = {
          first_name: typeof payload?.sender_first_name === 'string' ? payload.sender_first_name : null,
          image_url: image?.image_url ?? null,
          image_thumbnail_url: image?.image_thumbnail_url ?? null,
        };
        return { ...r, category, sender };
      }),
      unread: Number(countRows[0].unread),
    });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #194: unread notification count only (cheap poll for badge). */
meRouter.get('/notifications/count', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(
      `SELECT COUNT(*) AS unread FROM member_notifications mn WHERE mn.gym_id = ? AND mn.member_id = ? AND mn.read_at IS NULL AND ${ACTIVE_REMINDER_ONLY_SQL} AND ${ALERT_WINDOW_SQL}`,
      [gymId, memberId],
    );
    res.json({ unread: Number(rows[0].unread) });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #194: mark all notifications read (must be before /:id/read to avoid param capture). */
meRouter.put('/notifications/read-all', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rowCount } = await db.query(
      // #3803: the Alerts page calls this when it opens; it reads only the
      // alerts the page shows (the 30-day window), never older ones.
      `UPDATE member_notifications mn SET mn.read_at = UTC_TIMESTAMP()
        WHERE mn.gym_id = ? AND mn.member_id = ? AND mn.read_at IS NULL AND ${ALERT_WINDOW_SQL}`,
      [gymId, memberId],
    );
    res.json({ updated: rowCount });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #194: mark a single notification read. */
meRouter.put('/notifications/:id/read', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rowCount } = await db.query(
      'UPDATE member_notifications SET read_at = UTC_TIMESTAMP() WHERE id = ? AND gym_id = ? AND member_id = ? AND read_at IS NULL',
      [req.params.id, gymId, memberId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Notification not found or already read' });
    res.status(204).send();
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// ── Push device tokens ──────────────────────────────────────────────────────

/**
 * #1072 (mobile app WP1): register this device for push.
 *
 * An **upsert**, because the native shell registers on every sign-in (WP2) and a
 * token that has not changed must not accumulate rows — the repeat call simply
 * refreshes `last_seen_at`. It is also what takes a shared device over: the
 * unique key is `(platform, token)` and not the member, so a second member
 * signing in on the same phone re-points the row at themselves rather than
 * leaving the first member's alerts going to a device that is no longer theirs
 * (migration 221's note).
 *
 * The member is the authenticated one and is never read from the request
 * (`resolveMemberId()`), so there is no member id to tamper with, and the write
 * carries `gym_id` like every other query here.
 */
meRouter.post('/devices', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  // `parseDeviceRegistration()` is the only place the body is judged, so an
  // unknown platform or a blank token is a 400 here rather than a row that can
  // never be delivered to (and that would hold the unique key).
  const parsed = parseDeviceRegistration(req.body);
  if (!parsed.registration) return res.status(400).json({ error: parsed.error });
  const { platform, token, appId } = parsed.registration;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    await db.query(
      `INSERT INTO member_device_tokens (gym_id, member_id, platform, app_id, token)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), member_id = VALUES(member_id),
                               app_id = VALUES(app_id), last_seen_at = UTC_TIMESTAMP()`,
      [gymId, memberId, platform, appId, token],
    );
    const { rows } = await db.query(
      // Scoped by gym and member although the upsert above has just re-pointed
      // both at this caller: the unique key is global, so an unscoped read
      // would be relying on that write for its safety rather than saying it
      // (CLAUDE.md — every query filters by `gym_id`).
      `SELECT id, platform, app_id, last_seen_at, created_at
         FROM member_device_tokens
        WHERE gym_id = ? AND member_id = ? AND platform = ? AND token = ?`,
      [gymId, memberId, platform, token],
    );
    // The token itself is not echoed: the caller already has it, and it is the
    // one value here that identifies a device.
    res.status(201).json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/**
 * #1072: unregister this device (WP2 calls it on sign-out).
 *
 * Scoped to the authenticated member's own rows, so another member's token is a
 * 404 rather than a silent deletion — which is the whole of this route's
 * authorization, since the token is the only thing the path names.
 */
meRouter.delete('/devices/:token', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rowCount } = await db.query(
      'DELETE FROM member_device_tokens WHERE gym_id = ? AND member_id = ? AND token = ?',
      [gymId, memberId, req.params.token],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Device token not found' });
    res.status(204).send();
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// ── Member payment requests ─────────────────────────────────────────────────

const memberPaymentRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  // Key on Clerk userId — all requests here are authenticated, so userId is always present.
  // Explicitly avoiding req.ip to prevent the express-rate-limit IPv6 validation warning.
  keyGenerator: (req) => (req as any).auth?.userId ?? 'unauthenticated',
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: 'Too many payment requests. Please try again later.' }),
});

/** Member's own payment request history. */
meRouter.get('/payment-requests', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query(
      // #788: a card replacement writes a `payment_requests` row to carry its
      // page token, but it is a verification and not a payment — it must not
      // appear in the member's payment history, and the return page's "has
      // anything completed?" poll must not read one as a paid fee.
      `SELECT pr.id, pr.anchor_plan_snapshot_id AS user_membership_id, pr.amount, pr.currency, pr.status,
              pr.provider, pr.source, pr.created_at, pr.completed_at,
              bp.recurring_billing_interval AS billing_interval,
              bp.recurring_billing_unit AS billing_unit,
              -- #3286: the Product Set whose checkout this request is an attempt on.
              be.product_set_id,
              pr.billing_event_id,
              -- #3498 stage 2: an event staff sent to be paid; the cart card's to show, not the fee prompt's.
              (be.id IS NOT NULL AND ${eventPaymentSql('be')}) AS event_payment
       FROM payment_requests pr
       LEFT JOIN billing_events be ON be.id = pr.billing_event_id AND be.gym_id = pr.gym_id
       -- #2125 M6b-16: the assignment's plan is its current plan snapshot's.
       LEFT JOIN plan_snapshots pa ON pa.gym_id = pr.gym_id AND ${assignmentOfLegacyIdSql('pr.anchor_plan_snapshot_id')}
       LEFT JOIN billing_policies bp ON bp.membership_plan_id = pa.membership_plan_id AND bp.gym_id = pr.gym_id
       WHERE pr.gym_id = ? AND pr.member_id = ? AND pr.source <> ?
         -- #2480: a refund is not a payment the member made.
         AND pr.transaction_type = 'payment'
       ORDER BY pr.created_at DESC`,
      [gymId, memberId, CARD_UPDATE_SOURCE],
    );
    res.json(rows);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** Member self-initiates a payment for their active membership. Stamps consent_given_at. */
meRouter.post('/payment-requests', requireRole('member'), memberPaymentRateLimit as any, savedMethodChoiceOfCaller, confirmationRoute('member_pay', async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);

    // #956 (migration 213): a Member holds at most one live Membership Plan
    // again, so "their active membership" is a single row and the member never
    // has to say which one they are paying for. `user_membership_id` is still
    // accepted — a client written against #634 keeps working, and it narrows the
    // read to the row it names rather than selecting one — but #634's
    // `409 multiple_active_memberships` is gone with the state that produced it.
    const rawRequestedId = req.body?.user_membership_id;
    let requestedId: number | null = null;
    if (rawRequestedId !== undefined && rawRequestedId !== null) {
      requestedId = Number(rawRequestedId);
      if (!Number.isInteger(requestedId) || requestedId <= 0) {
        return res.status(400).json({ error: 'user_membership_id must be a positive integer' });
      }
    }
    // #1325 PR 3a: a Pending Payment ProductSet is what Pay now is for, ahead of
    // any assignment. Its checkout reuses the initial event Save & Pay wrote
    // (a new attempt on it), and the webhook that settles it activates the set.
    // Naming a plan of that set (`user_membership_id`) pays the same whole checkout: the payment
    // activates every plan the set carries, so it is never asked for the named plan's fee alone.
    const namesPendingPlan = requestedId !== null && (await db.query(
      `SELECT um.id FROM ${OWNED_ASSIGNMENT_ROWS_SQL} um WHERE um.id = ? AND um.status = 'pending_payment'`,
      [gymId, memberId, requestedId])).rows.length > 0;
    // #2533 stage 2: staff cancelled that payment; no new attempt on it.
    if (namesPendingPlan && (await openInitialEventForAssignment(db, gymId, requestedId!))?.cancelled) {
      return res.status(409).json({ error: 'billing_event_cancelled', message: 'The payment of this membership was cancelled.' });
    }
    if (requestedId === null || namesPendingPlan) {
      const { rows: pendingSets } = await db.query<any>(
        `SELECT ps.id, ps.starts_at, ps.previous_product_set_id, m.email AS member_email
           FROM product_sets ps JOIN members m ON m.id = ps.owner_member_id
          WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'pending_payment'
            ${namesPendingPlan ? `AND ${productSetOfLegacyAssignmentSql('?')}` : ''}
          ORDER BY ps.id DESC LIMIT 1`,
        namesPendingPlan ? [gymId, memberId, requestedId] : [gymId, memberId],
      );
      if (pendingSets[0]) {
        // #4121: an Admin hand-off to the Members App wrote no initial event, so this Pay prices the
        // version as its commit does (`commitCharge()`: a replacement owes only what is new) and
        // `createProductSetCheckout()` writes the event; an event already written keeps its amount.
        noteConfirmation({ productSetId: Number(pendingSets[0].id) });
        const { startsAt, charge } = await commitCharge(gymId, pendingSets[0]);
        if (!charge || !(charge.amount > 0)) {
          return res.status(400).json({ error: 'This membership owes nothing for its current billing cycle' });
        }
        const checkout = await createProductSetCheckout({
          gymId, productSetId: Number(pendingSets[0].id), memberId,
          memberEmail: pendingSets[0].member_email ?? '', startsAt, charge,
          actor: resolveRequestActor(ctx),
          requestLocale: getRequestLocale(req),
        });
        return res.status(201).json({ id: checkout.paymentRequestId, checkoutUrl: checkout.checkoutUrl });
      }
    }
    const params: any[] = [gymId, memberId];
    // #2125 M6b-15: the member's assignments come from `plan_snapshots` (each one's current snapshot).
    let sql = `SELECT um.id, um.status, m.email AS member_email
       FROM ${OWNED_ASSIGNMENT_ROWS_SQL} um
       JOIN members m ON m.id = um.member_id
       WHERE um.status IN ('pending_payment', ${RUNNING_ASSIGNMENT_STATUSES_SQL})`;
    if (requestedId !== null) { sql += ' AND um.id = ?'; params.push(requestedId); }
    // #1108 stage 2: a row awaiting its first payment is the one Pay now is
    // for, ahead of a plan already active.
    sql += " ORDER BY FIELD(um.status, 'pending_payment', 'active'), um.starts_at DESC, um.id DESC";
    const { rows: umRows } = await db.query<{ id: number; status: string; member_email: string }>(sql, params);
    if (!umRows[0]) return res.status(404).json({ error: 'No active membership found' });
    const um = umRows[0];

    const { rows: ctRows } = await db.query<{ id: number }>(
      `SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1`,
    );
    if (!ctRows[0]) return res.status(500).json({ error: 'charge_type membership_fee not configured' });

    // #635 stage 15 — the Member is asked for the fee resolved on the cycle they
    // are next charged for, the same number My Membership shows them and the
    // nightly run would take. A cycle that owes nothing is not payable at all.
    const fee = await currentMembershipFee(gymId, um.id);
    if (fee == null) return res.status(404).json({ error: 'No active membership found' });
    if (!(fee > 0)) {
      return res.status(400).json({ error: 'This membership owes nothing for its current billing cycle' });
    }
    // #2123: a family obligation is paid by the Family Owner and the card the payment
    // stores is theirs, so a beneficiary cannot raise the payment themselves.
    const payer = await resolvePayerFor(db, gymId, memberId);
    if (payer.viaFamily) {
      return res.status(403).json({ error: 'family_owner_pays', message: 'Your family owner pays for this membership' });
    }
    const amount = toMinorUnits(fee);
    const orderId = crypto.randomUUID();
    const pageToken = crypto.randomUUID();
    const pageTokenExpires = new Date(Date.now() + 10 * 60 * 1000);

    req.log.info({ orderId, memberId, amount }, 'Member payment request created');

    const provider = getPaymentProvider();
    const result = await provider.createPaymentRequest({
      orderId,
      amount,
      currency: 'EUR',
      description: 'Membership fee',
      memberEmail: um.member_email,
      okUrl: process.env.PAYMENT_OK_URL ?? '',
      koUrl: process.env.PAYMENT_KO_URL ?? '',
      notificationUrl: process.env.PAYMENT_NOTIFICATION_URL ?? '',
      // #4437: the member pays for themselves here (a family member is refused above).
      startRecurringSequence: await checkoutStartsRecurringSequence(db, gymId, payer.payerMemberId),
    });

    req.log.info({ orderId, providerOrderId: result.providerOrderId }, 'Provider API call succeeded');

    const { insertId } = await db.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id,
          status, provider, provider_order, provider_ref, page_token, page_token_expires,
          consent_given_at, source, created_by)
       VALUES (?, ${ANCHOR_PLAN_SNAPSHOT_VALUE_SQL}, ?, ?, ?, 'EUR', ?, 'pending', 'monei', ?, ?, ?, ?, UTC_TIMESTAMP(), 'customer', ?)`,
      [gymId, um.id, gymId, memberId, payer.payerMemberId, fee.toFixed(2), ctRows[0].id, orderId, result.providerOrderId, pageToken, pageTokenExpires, resolveRequestActor(ctx)],
    );

    await recordPaymentAttempt(db, insertId);
    const checkoutUrl = await payerCheckoutUrl({ gymId, memberId, pageToken, requestLocale: getRequestLocale(req) });
    res.status(201).json({ id: insertId, checkoutUrl });
  } catch (err: any) {
    req.log.error({ err: (err as Error).message }, 'Member payment request creation failed');
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
}));

// ── Member stored card (#788) ───────────────────────────────────────────────

const memberCardUpdateRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  keyGenerator: (req) => (req as any).auth?.userId ?? 'unauthenticated',
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: 'Too many card update requests. Please try again later.' }),
});

/**
 * The card the member's recurring charges are taken from, what they may do with
 * it, and how their last replacement attempt went. The token itself never
 * leaves the API — `describeStoredCard()` projects brand, last4 and when the
 * current card was stored, and nothing else.
 */
meRouter.get('/payment-method', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const [payment_method, removalBlock, last_update, saved] = await Promise.all([
      loadStoredCard(gymId, memberId),
      loadCardRemovalBlock(gymId, memberId),
      loadLatestCardUpdate(gymId, memberId),
      savedMethodView(gymId, memberId),
    ]);
    res.json({
      payment_method,
      // #4124: whether the member may pay a pending payment with this card themselves.
      usable_for_payment: saved.usable,
      can_remove: payment_method != null && removalBlock == null,
      removal_blocked_reason: payment_method != null ? removalBlock : null,
      last_update,
    });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/**
 * Starts a card replacement: a zero-amount verification on the isolated payment
 * page, never a charge. Available whatever the membership owes this cycle and
 * whatever its status — the point of #788 is that updating a card used to cost a
 * whole membership fee and was only offered when the cycle happened to owe one.
 * The member has no card stored yet? Then this is how they store their first one
 * without paying ahead of the nightly run.
 */
meRouter.post('/payment-method/replace-requests', requireRole('member'), memberCardUpdateRateLimit as any, async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows: memberRows } = await db.query<{ email: string | null }>(
      'SELECT email FROM members WHERE id = ? AND gym_id = ?',
      [memberId, gymId],
    );
    // Register now (Oscar, 2026-12-01): a member registers with the gateway
    // whether or not they hold a plan — the request then names no assignment.
    const userMembershipId = await resolveCardUpdateMembership(gymId, memberId);

    const created = await createCardUpdateRequest({
      gymId,
      memberId,
      memberEmail: memberRows[0]?.email ?? '',
      userMembershipId,
      actor: resolveRequestActor(ctx),
      requestLocale: getRequestLocale(req),
      stampConsent: true,
    });

    req.log.info({ memberId, paymentRequestId: created.id }, 'Member card replacement request created');
    res.status(201).json(created);
  } catch (err: any) {
    req.log.error({ err: (err as Error).message }, 'Member card replacement request failed');
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/**
 * Removes the stored card. Refused with 409 while any of the member's
 * assignments is still scheduled to be charged (#788 §3): the nightly run skips
 * an assignment with no `payment_methods` row *silently*, so a member under a
 * live contract could stop paying without the gym ever seeing a failure. The
 * decision is `cardRemovalBlock()`, and replacing the card — the case this
 * ticket exists for — is never blocked.
 */
meRouter.delete('/payment-method', requireRole('member'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const stored = await loadStoredCard(gymId, memberId);
    if (!stored) return res.status(404).json({ error: 'No stored card' });

    const blocked = await loadCardRemovalBlock(gymId, memberId);
    if (blocked) {
      return res.status(409).json({
        error: blocked,
        message: 'This card pays for a membership that is still scheduled to be charged. Replace it, or cancel the membership first.',
      });
    }

    await db.query(
      'DELETE FROM payment_methods WHERE gym_id = ? AND member_id = ?',
      [gymId, memberId],
    );
    req.log.info({ memberId }, 'Member removed their stored card');
    res.status(204).send();
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #194: upcoming confirmed bookings (sessions + events) within the next 30 days. */
meRouter.get('/upcoming', requireRole('member'), requireFeatureEnabled('member_web.my_bookings'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const now = new Date().toISOString();
    const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const { centerId, defaultCenterId } = getCenterContext(req);
    const where: string[] = [
      'ceb.gym_id = ?', 'ceb.member_id = ?', "ceb.status IN ('booked','pre_booked')",
      "ce.status = 'scheduled'", 'ce.starts_at >= ?', 'ce.starts_at <= ?',
    ];
    const params: any[] = [gymId, memberId, now, future];
    if ((centerId ?? defaultCenterId) != null) {
      // See the matching comment in GET /me/schedule (#478): a NULL center_id
      // occurrence isn't tied to a specific center and must stay visible.
      where.push('(ce.center_id IS NULL OR ce.center_id = ?)');
      params.push(centerId ?? defaultCenterId);
    }

    const { rows: sessionRows } = await db.query(
      `SELECT ceb.id AS booking_id,
              ce.id AS entity_id, ${occurrenceName(req)} AS title, sp.name AS space_name,
              ${memberTrainerNameSql('tm')} AS trainer_name, ce.starts_at, ce.ends_at
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
       LEFT JOIN activity_types at ON at.id = ce.activity_type_id
       LEFT JOIN spaces sp ON sp.id = ce.space_id
       LEFT JOIN gym_memberships tm ON tm.id = ce.trainer_membership_id
       WHERE ${where.join(' AND ')}
       ORDER BY ce.starts_at ASC`,
      params,
    );

    res.json(sessionRows);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #194: past booking history (sessions + events), paginated. */
// #3731 stage 4: read only by My Bookings' Past tab, so it is behind that tab's flag too.
meRouter.get('/activity-history', requireRole('member'), requireFeatureEnabled('member_web.my_bookings'), requireFeatureEnabled('member_web.my_bookings.past'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? 20), 10) || 20, 1), 100);
  const offset = Math.max(parseInt(String(req.query.offset ?? 0), 10) || 0, 0);
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const cutoff = new Date().toISOString();

    const { centerId } = getCenterContext(req);
    const where: string[] = ['ceb.gym_id = ?', 'ceb.member_id = ?', 'ce.starts_at < ?'];
    const params: any[] = [gymId, memberId, cutoff];
    // #3926: the Past tab applies the same entitled-location rule as Upcoming.
    const locationScope = await memberLocationScope(db, gymId, memberId);
    const locationCond = locationFilterSql(locationScope, req.query.center_id as string | undefined, centerId ?? null);
    if (locationCond) { where.push(locationCond.sql); params.push(...locationCond.params); }

    const { rows: sessionRows } = await db.query(
      `SELECT ceb.id AS booking_id,
              ce.id AS entity_id, ${occurrenceName(req)} AS title,
              ce.starts_at, ce.ends_at, ceb.status AS booking_status,
              ceb.attendance_status, ceb.cancelled_at,
              -- #4879: the occurrence's own intensity, as GET /me/schedule reports it.
              ce.intensity_level,
              -- #2326: the event's own image, else the Activity's (as upcoming bookings).
              COALESCE(NULLIF(TRIM(ce.image_url), ''), NULLIF(TRIM(at.image_url), '')) AS class_type_image_url,
              ${occurrenceDescription(req)} AS class_type_description
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
       LEFT JOIN activity_types at ON at.id = ce.activity_type_id
       WHERE ${where.join(' AND ')}
       ORDER BY ce.starts_at DESC`,
      params,
    );

    const page = sessionRows.slice(offset, offset + limit);
    // #3180: who else attended each event, split by splitPastBookingAttendees() —
    // the caller's Family by name, everybody else as a count only.
    const eventIds = [...new Set(page.map((r: any) => Number(r.entity_id)))];
    let attendees = new Map<number, PastBookingAttendees>();
    if (eventIds.length > 0) {
      const family = await familyWalletOf(db, gymId, memberId);
      const { rows: attendeeRows } = await db.query<any>(
        `SELECT ab.calendar_event_id, ab.member_id,
                am.name
           FROM calendar_event_bookings ab
           LEFT JOIN members am ON am.id = ab.member_id AND am.gym_id = ab.gym_id
          WHERE ab.gym_id = ? AND ab.status IN ('booked','pre_booked') AND ab.attendance_status = 'present'
            AND ab.calendar_event_id IN (${eventIds.map(() => '?').join(', ')})`,
        [gymId, ...eventIds],
      );
      attendees = splitPastBookingAttendees(eventIds, attendeeRows, memberId, family.memberIds);
    }
    const items = page.map((r: any) => ({
      ...r,
      ...(attendees.get(Number(r.entity_id)) ?? { family_attendees: null, other_attendees_count: 0 }),
    }));
    res.json({ items, limit, offset });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// #2937 — the priced lines of a page of the member's Billing Events, keyed by
// event. The ids come from the member's own ledger read above, and the gym is
// filtered again here, so no other member's or gym's line can be returned.
async function loadMemberBillingEventLines(gymId: number | string, eventIds: number[]) {
  const byEvent = new Map<number, Array<{
    id: number; kind: string; source: string | null; item_name: string; quantity: number;
    regular_unit_price: string | null; promotion_name: string | null; amount: string; reasons: LineReason[];
  }>>();
  const ids = eventIds.filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) return byEvent;
  const { rows } = await db.query<any>(
    `SELECT id, billing_event_id, kind, source, item_name, quantity, regular_unit_price, promotion_name, amount
       FROM billing_event_lines
      WHERE gym_id = ? AND billing_event_id IN (${ids.map(() => '?').join(', ')})
      ORDER BY billing_event_id, id`,
    [gymId, ...ids],
  );
  // #4563 — every treatment that explains each line (the Admin's Billing Event read), so the Members
  // App names a manual adjustment and its figure beside the line it priced.
  const reasonsByLine = new Map<number, any[]>();
  if (rows.length > 0) {
    const { rows: reasonRows } = await db.query<any>(
      `SELECT billing_event_line_id, reason_type, source, reason_code, action, value, gross_value, name,
              duration_count, duration_unit
         FROM billing_event_line_reasons
        WHERE gym_id = ? AND billing_event_line_id IN (${rows.map(() => '?').join(', ')})
        ORDER BY billing_event_line_id, position`,
      [gymId, ...rows.map((r: any) => Number(r.id))],
    );
    for (const r of reasonRows) {
      const key = Number(r.billing_event_line_id);
      reasonsByLine.set(key, [...(reasonsByLine.get(key) ?? []), r]);
    }
  }
  for (const r of rows) {
    const key = Number(r.billing_event_id);
    const list = byEvent.get(key) ?? [];
    list.push({
      id: Number(r.id), kind: r.kind, source: r.source ?? null, item_name: r.item_name, quantity: Number(r.quantity),
      regular_unit_price: r.regular_unit_price, promotion_name: r.promotion_name, amount: r.amount,
      reasons: lineReasonsView(reasonsByLine.get(Number(r.id)) ?? []),
    });
    byEvent.set(key, list);
  }
  return byEvent;
}

/**
 * The member's own ledger rows, shaped as `GET /me/billing-events` reports them.
 * `extraWhere` / `extraParams` narrow the member's scope; `tail` is the ORDER BY
 * and LIMIT. #3437: the Past Payments page reads the same shape through it, so
 * one payment cannot read two ways on two subcards.
 */
async function loadMemberLedgerItems(
  gymId: string,
  scope: ScopeSql,
  extraWhere: string[],
  extraParams: Array<string | number>,
  tail: string,
): Promise<any[]> {
  // #1123 §4 — each past event reports its `status` ("Status: Paid"). Since
  // #3816 stage 3 it is the event's persisted `billing_events.status`, the
  // value the staff ledger shows too, so the two apps cannot disagree.
  // #4645 stage 3: the events the caller may read as payer (and, as a Viewer, the owner's paid
  // since their grant), `billingEventReadSql()` — never by beneficiary.
  const where = ['be.gym_id = ?', scope.sql, "be.event_type <> 'card_verification'", ...extraWhere];
  const { rows } = await db.query<any>(
    `SELECT be.id, be.event_type, be.name, be.previous_status, be.new_status,
            be.amount, be.notes, be.created_at, be.receipt_number, be.receipt_issued_at, be.cancelled_at, be.expired_at,
            be.billing_date, be.status AS persisted_status,
            ct.code AS charge_type_code,
            ${recordedPayerSql('be')} AS payer_id,
            (SELECT pm.name FROM members pm WHERE pm.id = ${recordedPayerSql('be')} AND pm.gym_id = be.gym_id) AS payer_name,
            (SELECT pr.amount FROM payment_requests pr
              WHERE pr.billing_event_id = be.id AND pr.transaction_type = 'payment' AND pr.status = 'completed'
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS collected_amount,
            (SELECT pr.payment_method_name FROM payment_requests pr WHERE pr.billing_event_id = be.id AND pr.payment_method_name IS NOT NULL ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS payment_method_name
     FROM billing_events be
     LEFT JOIN charge_types ct ON ct.id = be.charge_type_id
     WHERE ${where.join(' AND ')}
     ${tail}`,
    [gymId, ...scope.params, ...extraParams],
  );
  // #2936 — the latest stored document of each kind, for the download actions.
  const documents = await loadMemberPaymentDocuments(gymId, rows);
  // #2937 — each event's own priced lines (#1474), for the expanded row.
  // Read-only, tenant-scoped, one query for the page; nothing re-prices them.
  const linesByEvent = await loadMemberBillingEventLines(gymId, rows.map((r: any) => Number(r.id)));
  // #3297 — full or partial refund, from the one refund summary (#2480).
  const refundsByEvent = await loadRefundSummaries(gymId, rows.map((r: any) => Number(r.id)));
  return rows.map(({
    receipt_issued_at: _receiptIssuedAt, billing_date, persisted_status, collected_amount, expired_at, payer_id, payer_name, ...row
  }: any) => ({
    ...row,
    // #4645 stage 3: who paid it (the recorded payer), so a Viewer tells the owner's from their own.
    payer: { id: Number(payer_id), name: payer_name ?? null },
    // #3816 stage 3: the persisted status (`billing_events.status`), as on the
    // staff list, and every event carries the day it is (or was) executed on,
    // which is what the Payments view groups by.
    // #3864: a checkout's event the 24-hour expiry closed is persisted `expired_24h`.
    status: shownBillingEventStatus(persisted_status, null),
    scheduled_date: scheduledExecutionDate(billing_date, row.created_at),
    payment_type: paymentCoverage(collected_amount, row.amount),
    refund_type: refundCoverage(refundsByEvent.get(Number(row.id))?.refund_state),
    documents: documents.get(Number(row.id)) ?? [],
    lines: linesByEvent.get(Number(row.id)) ?? [],
  }));
}

// #3437 — **Past Payments**, a page at a time: the newest three by default,
// then the next ones from `cursor`, narrowed by execution date and Product
// before the page is cut (`domain/pastPaymentsQuery.ts` decides all of it).
// The Family Owner's, as the rest of the Payments tab (#2776).
meRouter.get('/billing-events/past', requireRole('member'), requireFeatureEnabled(MY_PRODUCTS_PAYMENTS_FLAG), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const parsed = parsePastPaymentsQuery(req.query as Record<string, unknown>);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const { query } = parsed;
  try {
    const callerId = await resolveMemberId(gymId, ctx);
    // #4645 stage 3: every Member reads what they paid; a Viewer also the owner's paid since their grant.
    const scope = billingEventReadSql(await memberFinancialReadScope(db, gymId, callerId));
    const { sql, params } = pastPaymentsConditions(query);
    // One row beyond the page says whether another page exists. `limit` is a
    // validated integer, written into the statement (no bound LIMIT).
    const rows = await loadMemberLedgerItems(
      gymId, scope, sql, params, `ORDER BY ${PAST_PAYMENTS_ORDER_SQL} LIMIT ${query.limit + 1}`,
    );
    const items = rows.slice(0, query.limit);
    const last = items[items.length - 1];
    const nextCursor = rows.length > query.limit && last
      ? encodePastPaymentsCursor({ date: last.scheduled_date, id: Number(last.id) })
      : null;
    res.json({ items, next_cursor: nextCursor });
  } catch (err) {
    next(err);
  }
});

// #3437 — the Products the Past Payments filter offers: the ones a line of one
// of the member's past payments names, by the line's own stored name (the
// latest one, should the Product have been renamed between payments).
meRouter.get('/billing-events/past/products', requireRole('member'), requireFeatureEnabled(MY_PRODUCTS_PAYMENTS_FLAG), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const callerId = await resolveMemberId(gymId, ctx);
    // #4645 stage 3: the same events Past Payments lists (`billingEventReadSql()`).
    const scope = billingEventReadSql(await memberFinancialReadScope(db, gymId, callerId));
    const { rows } = await db.query<any>(
      `SELECT bel.product_id,
              SUBSTRING_INDEX(GROUP_CONCAT(bel.item_name ORDER BY bel.id DESC SEPARATOR '\n'), '\n', 1) AS name
         FROM billing_event_lines bel
         JOIN billing_events be ON be.id = bel.billing_event_id AND be.gym_id = bel.gym_id
        WHERE be.gym_id = ? AND ${scope.sql} AND be.event_type <> 'card_verification'
          AND bel.product_id IS NOT NULL AND ${PAST_EVENT_SQL}
        GROUP BY bel.product_id
        ORDER BY name, bel.product_id`,
      [gymId, ...scope.params],
    );
    res.json({ items: rows.map((r: any) => ({ id: Number(r.product_id), name: String(r.name) })) });
  } catch (err) {
    next(err);
  }
});

// P1.8: read-only paginated ledger for the caller's own member row.
meRouter.get('/billing-events', requireRole('member'), requireFeatureEnabled(MY_PRODUCTS_PAYMENTS_FLAG), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? 50), 10) || 50, 1), 200);
  const offset = Math.max(parseInt(String(req.query.offset ?? 0), 10) || 0, 0);
  try {
    const callerId = await resolveMemberId(gymId, ctx);
    // #4645 stage 3: every Member reads the events they pay (their recorded payer), whatever their
    // family or role; a Viewer also the Family Owner's paid since their open grant started.
    const scope = billingEventReadSql(await memberFinancialReadScope(db, gymId, callerId));
    const { rows: countRows } = await db.query(
      `SELECT COUNT(*) AS total FROM billing_events be
        WHERE be.gym_id = ? AND ${scope.sql} AND be.event_type <> 'card_verification'`,
      [gymId, ...scope.params],
    );
    const items = await loadMemberLedgerItems(
      gymId, scope, [], [],
      `ORDER BY COALESCE(be.billing_date, DATE(be.created_at)) DESC, be.created_at DESC, be.id DESC
       LIMIT ${limit} OFFSET ${offset}`,
    );
    res.json({ items, total: Number(countRows[0].total), limit, offset });
  } catch (err) {
    next(err);
  }
});

// #1123 §5 — the member's own **Forecast Billing Events**: the Billing Event
// Forecast of the plan they hold, one group per future billing date, every
// amount the engine's.
//
// It is the Assigned Plan card's projection scoped to the caller
// (`memberBillingEventForecast`), so the Payments card's *Next Payment* — its
// first group, per the thread's "the next billing event in time" — is the same
// number the nightly run will charge. The route adds nothing of its own: no
// horizon, no pricing and no second read of the configuration.
meRouter.get('/billing-event-forecast', requireRole('member'), requireFeatureEnabled(MY_PRODUCTS_PAYMENTS_FLAG), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const callerId = await resolveMemberId(gymId, ctx);
    // #2776: the Payments tab is the Family Owner's.
    // #4309: a Viewer reads the Family Owner's.
    const memberId = await paymentsSubjectOrRefuse(res, gymId, callerId);
    if (memberId == null) return;
    res.json(await memberBillingEventForecast(gymId, memberId));
  } catch (err) {
    next(err);
  }
});

// #1121 stage 1 §3/§4 — the **Additional Products and Services** the gym offers,
// as the member's own page lists them.
//
// It is a read of `products` and nothing else (§7: no second catalogue), under
// the predicate `domain/memberProductCatalogue.ts` owns — `status = 'active'`
// and `enrollment_status = 'public'`, the thread's `Q1`.
//
// Since stage 2 each row also carries **this member's own** state for it
// (`purchase_state`, `purchasable`, §6), which is still not a second catalogue:
// the Products are the gym's, and what is per member is only what they have
// bought (`member_products_oneoff_snapshot`, the thread's `Q2`).
//
// Behind **both** feature flags, for the reason My Goals is (#1036): the section
// it appears in is `member_web.my_membership`, and the catalogue itself is
// `financials.products` — a gym that switched Products off did not mean "and
// offer them to members anyway".
meRouter.get(
  '/products',
  requireRole('member'),
  requireFeatureEnabled('member_web.my_membership'),
  requireFeatureEnabled('financials.products'),
  async (req: Request, res: Response, next: NextFunction) => {
    const ctx = getTenantContext(req);
    const { gymId } = ctx;
    try {
      const memberId = await resolveMemberId(gymId, ctx);
      const filter = parseProfessionalServiceFilter(req.query.professional_service_ids);
      if (!filter.ok) return res.status(400).json({ error: filter.error });
      // #2254: names and descriptions in the member's language (base text as fallback).
      const items = await memberProductCatalogue(gymId, memberId, filter.ids);
      const locale = getRequestLocale(req);
      const [localized, professionalServices] = await Promise.all([
        attachProductTranslations('product', items as any[], locale),
        // #2905: the options of the catalogue's Professional Service filter.
        memberProductServiceFilters(gymId, locale),
      ]);
      res.json({
        items: items.map((item, i) => ({
          ...item,
          name: localized[i].display_name,
          description: localized[i].display_description,
        })),
        professional_services: professionalServices,
      });
    } catch (err) {
      next(err);
    }
  },
);

// #2609 stage 2 — who a Product this member buys may be for: their family's
// members (themself included), or `[]` when they belong to none, in which case
// the Members App shows no choice and the purchase is theirs. The same list the
// staff selector reads (`loadEligibleAssignees()`), and the purchase route judges
// the answer again, so a member outside the family is a 400 whatever this said.
// Registered before nothing that could read `assignees` as a Product id: the only
// `/products/:id` route is the purchase `POST`.
meRouter.get(
  '/products/assignees',
  requireRole('member'),
  requireFeatureEnabled('member_web.my_membership'),
  requireFeatureEnabled('financials.products'),
  async (req: Request, res: Response, next: NextFunction) => {
    const ctx = getTenantContext(req);
    const { gymId } = ctx;
    try {
      const memberId = await resolveMemberId(gymId, ctx);
      res.json({ member_id: memberId, members: await loadEligibleAssignees(db, gymId, memberId) });
    } catch (err) {
      next(err);
    }
  },
);

// #1779 — the member's Professional Services balance, behind the section it
// appears in (`member_web.my_membership`). The member is never named by the request.
meRouter.get(
  '/professional-services',
  requireRole('member'),
  requireFeatureEnabled('member_web.my_membership'),
  async (req: Request, res: Response, next: NextFunction) => {
    const ctx = getTenantContext(req);
    const { gymId } = ctx;
    try {
      const memberId = await resolveMemberId(gymId, ctx);
      res.json({ items: await memberServiceBalances(gymId, memberId, getRequestLocale(req)) });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * #1121 stage 2 §5 — the member buys one.
 *
 * Self-service and final (the thread's `Q3`: no staff approval), so the route
 * is the whole of the purchase decision: it reads the Product through the
 * catalogue's own predicate, prices it with the figure the catalogue quoted,
 * raises the hosted-page payment and writes the `pending_payment` purchase the
 * webhook completes. Nothing is granted here — a purchase becomes the member's
 * when the provider says the money arrived, which is why
 * `POST` answers a checkout URL rather than a purchase.
 *
 * Its limiter is the fee route's: a payment attempt costs a provider round trip
 * and a hosted page, and a member who needs more than a handful an hour is
 * either stuck or probing. It is keyed on the Clerk user for the same reason
 * (`req.ip` triggers express-rate-limit's IPv6 validation warning, and every
 * caller here is authenticated).
 */
const memberPurchaseRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => (req as any).auth?.userId ?? 'unauthenticated',
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: 'Too many purchase attempts. Please try again later.' }),
});

meRouter.post(
  '/products/:id/purchase',
  requireRole('member'),
  requireFeatureEnabled('member_web.my_membership'),
  requireFeatureEnabled('financials.products'),
  memberPurchaseRateLimit as any,
  async (req: Request, res: Response, next: NextFunction) => {
    const ctx = getTenantContext(req);
    const { gymId } = ctx;
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ error: 'Invalid id' });
    }
    try {
      const memberId = await resolveMemberId(gymId, ctx);
      const { rows } = await db.query<{ name: string; email: string }>(
        'SELECT name, email FROM members WHERE gym_id = ? AND id = ?',
        [gymId, memberId],
      );
      const member = rows[0];
      if (!member) return res.status(404).json({ error: 'Member profile not found' });
      // #2770: only the Family Owner buys a Product.
      if (await refuseUnlessMayAdd(res, gymId, memberId)) return;

      // #1118 §5 — the Promotion the member applied, if any. It is the only
      // thing this body carries: the price is never the client's to name (it is
      // re-resolved and re-priced server-side from this id), and the member is
      // never named by the request at all (#1036).
      const rawPromotionId = (req.body ?? {}).promotion_id;
      let promotionId: number | null = null;
      if (rawPromotionId != null && rawPromotionId !== '') {
        promotionId = Number(rawPromotionId);
        if (!Number.isInteger(promotionId) || promotionId <= 0) {
          return res.status(400).json({ error: 'Invalid promotion_id' });
        }
      }

      // #1521 — several stackable Promotions may be applied; the direct discount
      // is an Admin's tool and a member's request naming one is refused, not
      // ignored, so a client bug cannot look like a working discount.
      const body = req.body ?? {};
      if (namesDirectAdjustment(body)) {
        return res.status(403).json({
          error: 'direct_discount_not_allowed',
          message: 'A direct discount can only be applied by an Admin',
        });
      }
      let promotionIds: number[] | undefined;
      if (body.promotion_ids != null) {
        if (!Array.isArray(body.promotion_ids)
          || !body.promotion_ids.every((v: unknown) => Number.isInteger(Number(v)) && Number(v) > 0)) {
          return res.status(400).json({ error: 'Invalid promotion_ids' });
        }
        promotionIds = body.promotion_ids.map(Number);
      }

      const result = await startProductPurchase({
        gymId,
        memberId,
        memberName: member.name,
        memberEmail: member.email,
        productId,
        promotionId,
        promotionIds,
        requestLocale: getRequestLocale(req),
        // #2609: the family member the Product is for; the server refuses anyone outside the family.
        assignedMemberInput: body.assigned_member_id,
      });
      req.log.info(
        { memberId, productId, purchaseId: result.purchaseId },
        'Member product purchase started',
      );
      res.status(201).json(result);
    } catch (err: any) {
      if (err instanceof PurchaseRefused) {
        const { status, ...body } = purchaseBlockResponse(err.block);
        return res.status(status).json(body);
      }
      if (err instanceof PricingRefused) {
        const { status, ...body } = pricingRefusalResponse(err.refusal);
        return res.status(status).json(body);
      }
      if (err instanceof PromotionRefused) {
        // 409 rather than 400: the request was well formed and was true when
        // the member made it — what changed is the Promotion underneath it, so
        // re-reading the catalogue is the way out.
        return res.status(409).json({
          error: 'promotion_not_applicable',
          message: 'This promotion is no longer available for this product',
        });
      }
      if (err instanceof AssigneeRefused) return res.status(400).json({ error: err.code, message: err.message });
      if (err.status) return res.status(err.status).json({ error: err.message });
      req.log.error({ err: (err as Error).message }, 'Member product purchase failed');
      next(err);
    }
  },
);

// Member downloads their own receipt PDF
// #1862 — the member's own purchased Products (My Products and Services), with the
// visibility rule of `domain/memberOwnPurchases.ts`. The member is never named by the request.
meRouter.get(
  '/purchases',
  requireRole('member'),
  requireFeatureEnabled('member_web.my_membership'),
  async (req: Request, res: Response, next: NextFunction) => {
    const ctx = getTenantContext(req);
    const { gymId } = ctx;
    try {
      const memberId = await resolveMemberId(gymId, ctx);
      // #3539: `past_items` feeds *Past Plans and Products*; `items` stays the current list.
      // #4309 stage 2: a family Viewer also reads the Family Owner's (each listed once). The
      // list carries no action — Pay and Cancel are the Purchases tab's, scoped to the caller.
      const viewOwnerId = await familyViewOwnerId(db, gymId, memberId);
      const subjects = viewOwnerId == null ? [memberId] : [memberId, viewOwnerId];
      const read = await Promise.all(subjects.map((id) => Promise.all([
        loadOwnPurchases(gymId, id), loadPastOwnPurchases(gymId, id),
      ])));
      const items = uniqueBy(read.flatMap(([own]) => own), (p: any) => `${p.source ?? ''}-${p.id}`);
      const pastItems = uniqueBy(read.flatMap(([, past]) => past), (p) => p.id)
        .sort((a, b) => b.end_date.localeCompare(a.end_date) || a.id.localeCompare(b.id));
      res.json({ items, past_items: pastItems });
    } catch (err) {
      next(err);
    }
  },
);

// #1862 — Pay on a purchase awaiting payment: a fresh page token on its existing request.
meRouter.post(
  '/purchases/:id/pay',
  requireRole('member'),
  requireFeatureEnabled('member_web.my_membership'),
  memberPurchaseRateLimit as any,
  savedMethodChoiceOfCaller,
  confirmationRoute('member_purchase_pay', async (req: Request, res: Response, next: NextFunction) => {
    const ctx = getTenantContext(req);
    const { gymId } = ctx;
    const purchaseId = Number(req.params.id);
    if (!Number.isInteger(purchaseId) || purchaseId <= 0) {
      return res.status(400).json({ error: 'Invalid id' });
    }
    try {
      const memberId = await resolveMemberId(gymId, ctx);
      const result = await reissuePurchaseCheckout({
        gymId, memberId, purchaseId, requestLocale: getRequestLocale(req),
      });
      if (result) return res.json(result);
      // #4121: a purchase staff handed off to the Members App has no payment yet; this Pay writes
      // its Billing Event and first payment request (`payHandedOffPurchase()`), once.
      const { rows: line } = await db.query<{ purchase_id: number | null }>(
        `SELECT purchase_id FROM product_oneoff_snapshots
          WHERE gym_id = ? AND member_id = ? AND source_id = ? AND status = 'pending_payment'
         UNION ALL
         SELECT purchase_id FROM product_session_snapshots
          WHERE gym_id = ? AND member_id = ? AND source_id = ? AND status = 'pending_payment'`,
        [gymId, memberId, purchaseId, gymId, memberId, purchaseId]);
      const cartId = line[0]?.purchase_id == null ? null : Number(line[0].purchase_id);
      if (cartId == null) return res.status(404).json({ error: 'No purchase awaiting payment found' });
      const { rows: m } = await db.query<{ email: string | null; name: string | null }>(
        'SELECT email, name FROM members WHERE gym_id = ? AND id = ?', [gymId, memberId]);
      const started = await payHandedOffPurchase({
        gymId, memberId, cartId, memberEmail: m[0]?.email ?? '',
        actorName: resolveRequestActor(ctx) ?? m[0]?.name ?? null, requestLocale: getRequestLocale(req),
      });
      if (started) return res.json({ checkoutUrl: started.checkoutUrl });
      // #4124: its last attempt failed (a rejected saved card): a new attempt on the same event.
      const retried = await retryPurchaseCheckout({
        gymId, memberId, cartId, memberEmail: m[0]?.email ?? '',
        actorName: resolveRequestActor(ctx) ?? m[0]?.name ?? null, requestLocale: getRequestLocale(req),
      });
      if (!retried) return res.status(404).json({ error: 'No purchase awaiting payment found' });
      res.json({ checkoutUrl: retried.checkoutUrl });
    } catch (err) {
      if (err instanceof HandOffRefused) return res.status(err.status).json({ error: err.code, message: err.message });
      next(err);
    }
  }, 'purchaseId'),
);

meRouter.get('/receipts/:billingEventId', requireRole('member'), requireFeatureEnabled('member_web.my_membership'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const billingEventId = parseInt(String(req.params.billingEventId), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });

  try {
    const callerId = await resolveMemberId(gymId, ctx);
    // #2936: documents are part of the Payments tab. #4645 stage 3: of an event the caller reads there.
    const scope = billingEventReadSql(await memberFinancialReadScope(db, gymId, callerId));
    const { rows: evRows } = await db.query<any>(
      `SELECT be.id, be.event_type, be.amount, be.receipt_number, be.receipt_issued_at,
              ct.code AS charge_type_code, m.name AS member_name
       FROM billing_events be
       LEFT JOIN charge_types ct ON ct.id = be.charge_type_id
       LEFT JOIN members m ON m.id = be.member_id
       WHERE be.id = ? AND be.gym_id = ? AND ${scope.sql}`,
      [billingEventId, gymId, ...scope.params],
    );
    if (evRows.length === 0) return res.status(404).json({ error: 'Not found' });
    const ev = evRows[0];
    if (!ev.receipt_number) return res.status(404).json({ error: 'Receipt not yet generated' });

    // #2884: the member's receipt is the stored receipt document (#2567 stage 2),
    // with every line at its own rate, never a second rendering.
    const pdfBuffer = await receiptPdf({
      gymId,
      eventId: ev.id,
      receiptNumber: ev.receipt_number,
      issuedAt: new Date(ev.receipt_issued_at),
      memberName: ev.member_name,
      chargeTypeCode: ev.charge_type_code,
      amount: parseFloat(ev.amount),
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="recibo-${ev.receipt_number}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});

// #2936 — the member downloads the latest stored invoice of one of their own
// Billing Events. Only the invoice `memberPaymentDocuments()` offers for that
// event is served (a replaced or superseded one is a 404), from its stored
// representation (paid, else not-paid); nothing is issued or rendered here.
meRouter.get('/invoices/:id/pdf', requireRole('member'), requireFeatureEnabled('member_web.my_membership'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const invoiceId = parseInt(String(req.params.id), 10);
  if (!invoiceId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const callerId = await resolveMemberId(gymId, ctx);
    // #4645 stage 3: a document of an event the caller reads on the Payments tab.
    const scope = billingEventReadSql(await memberFinancialReadScope(db, gymId, callerId));
    const event = await ownEventOfDocument(gymId, scope, 'invoices', invoiceId);
    if (!event) return res.status(404).json({ error: 'Not found' });
    const offered = (await loadMemberPaymentDocuments(gymId, [event])).get(event.id) ?? [];
    if (!offered.some((d) => (d.kind === 'simplified_invoice' || d.kind === 'full_invoice') && d.id === invoiceId)) {
      return res.status(404).json({ error: 'Not found' });
    }
    const { rows } = await db.query<any>('SELECT * FROM invoices WHERE id = ? AND gym_id = ?', [invoiceId, gymId]);
    const inv = rows[0];
    const pdf = await readInvoiceDocument(gymId, invoiceId);
    if (!pdf) return res.status(404).json({ error: 'Not found' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="factura-${inv.fiscal_number}.pdf"`);
    res.send(pdf);
  } catch (err) {
    next(err);
  }
});

// #2936 — the member downloads the latest Refund Receipt of one of their own
// Billing Events (#2935). Only the one offered for that event is served.
meRouter.get('/refund-receipts/:id/pdf', requireRole('member'), requireFeatureEnabled('member_web.my_membership'), async (req: Request, res: Response, next: NextFunction) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const refundReceiptId = parseInt(String(req.params.id), 10);
  if (!refundReceiptId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const callerId = await resolveMemberId(gymId, ctx);
    // #4645 stage 3: a document of an event the caller reads on the Payments tab.
    const scope = billingEventReadSql(await memberFinancialReadScope(db, gymId, callerId));
    const event = await ownEventOfDocument(gymId, scope, 'refund_receipts', refundReceiptId);
    if (!event) return res.status(404).json({ error: 'Not found' });
    const offered = (await loadMemberPaymentDocuments(gymId, [event])).get(event.id) ?? [];
    if (!offered.some((d) => d.kind === 'refund_receipt' && d.id === refundReceiptId)) {
      return res.status(404).json({ error: 'Not found' });
    }
    const result = await refundReceiptPdf(gymId, refundReceiptId);
    if (!result) return res.status(404).json({ error: 'Not found' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="reembolso-${result.receiptNumber}.pdf"`);
    res.send(result.pdf);
  } catch (err) {
    next(err);
  }
});

/** #4309 stage 2 — the rows of `rows` with a distinct key, first occurrence kept. */
function uniqueBy<T>(rows: T[], key: (row: T) => string): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => { const k = key(row); if (seen.has(k)) return false; seen.add(k); return true; });
}
