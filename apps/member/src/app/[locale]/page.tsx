'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useApp } from '@/context/AppContext';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useApiClient } from '@/lib/apiClient';
import { useFeatureFlags, isFeatureEnabled } from '@/context/FeatureFlagsContext';
import { MemberCart } from '@/components/MemberCart';
import { HomeWeekProgress } from '@/components/HomeWeekProgress';
import { MembersSectionCard, useSectionImageUrl } from '@/components/MembersSectionCard';
import {
  memberTheme,
  noticeStyle,
  primaryButtonStyle,
  secondaryButtonStyle,
  sectionCardStyle,
  statusPillStyle,
} from '@/lib/memberChrome';
import type { MemberBackgroundSlot } from '@/lib/membersBackground';
import { EventServicesList, type EventService } from '@/components/EventServicesList';
import { BookingCardImage, BookingCardSummary, bookingCardStyles } from '@/components/BookingCard';
import { BOOKED_ON_KEY, CANCELLATION_NOTICE_TITLE_KEY, cancellationNoticeKey } from '@/lib/bookingCancellation';
import { BookingDetailDialog } from '@/components/BookingDetailDialog';
import { CancelBookingConfirmDialog } from '@/components/CancelBookingConfirmDialog';
import { isFamilyOnlyBooking } from '@/lib/familyParticipants';
import { ActivityMetaIcon } from '@/components/ActivityMetaIcon';
import { formatGymDate, formatGymTime } from '@/lib/gymFormat';
import { formatPaymentAmount } from '@/lib/memberPayments';
import { homePendingPayment } from '@/lib/memberProducts';
import { MEMBERSHIP_PATH } from '@/lib/membershipPages';
import { RETRY_PAYMENT_PARAM } from '@/lib/paymentReturn';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useEventFormatSettings } from '@/lib/useEventFormatSettings';
import { eventDayKey } from '@/lib/deviceTimeZone';
import { frequencyLabel, goalDetail, goalLabel, mealTitle, type NutritionGoalItem, type NutritionRestrictionItem } from '@/lib/nutritionFood';
import { MealThumbnail } from '@/components/MealThumbnail';
import { AlertSenderIcon, type AlertSender } from '@/components/AlertSenderIcon';
import { AlertTitleLine, AlertTypeLabel } from '@/components/StaffAlertContent';
import { alertEventPath } from '@/lib/alertEventLink';
import { NutritionItemThumbnail } from '@/components/NutritionItemThumbnail';
import type { MealImageFields } from '@/lib/mealThumbnail';
import { isCardNavigationClick } from '@/lib/homeNutritionSummary';
import { mealsCompletionStatus, mealsStatusKey, mealsStatusTone, type MealLog } from '@/lib/homeMealsStatus';
import { deviceToday } from '@/lib/trainingWeek';
import { homeDonuts, type GoalsOverallProgress, type SectionWeekProgress } from '@/lib/homeWeekProgress';
import { showsTodaysNutritionPlanHome } from '@/lib/membersAppFeatures';
import { publicAppBrand } from '@/lib/appTitle';
import { GymAppHeader } from '@/components/GymAppHeader';

interface UpcomingBooking {
  id: number;
  class_session_id: number;
  class_type_name: string;
  starts_at: string;
  ends_at: string;
  /** The same read the Calendar uses: the Activity's description and the event's own image, else the Activity's. */
  class_type_description?: string | null;
  class_type_image_url?: string | null;
  space_name: string | null;
  trainer_name: string | null;
  /** #4879 — the event's own intensity, 1–5; null when it has none. */
  intensity_level?: number | null;
  center_name: string | null;
  my_booking_status: 'booked' | 'pre_booked' | 'waitlisted' | 'attended' | 'no_show' | null;
  my_booking_id: number | null;
  /** #2476 — the same fields `GET /me/schedule` gives My Bookings. */
  my_waitlist_position?: number | null;
  booked_count?: number;
  waitlist_count?: number;
  can_cancel?: boolean;
  cancellation_block?: 'already_started' | 'window_closed' | null;
  /** #3946 — read for the expanded card, as My Bookings shows them. */
  booked_on?: string | null;
  effective_capacity?: number | null;
  location_type?: string | null;
  professional_service?: boolean;
  /** #2587 — the booking's own Professional Service, shown with a Booked chip. */
  my_professional_service_id?: number | null;
  professional_services?: EventService[];
}

interface Membership {
  plan_name: string | null;
  ends_at: string | null;
  status: 'active' | 'paused' | 'cancelled' | 'expired';
}

interface PendingMembership { membership_fee: number | null; product_set_id?: number | null }
interface PendingRequest { status: string; source?: string | null; amount: string; currency?: string | null; product_set_id?: number | null; event_payment?: boolean | number | null }

interface NotificationItem {
  id: number;
  type: string;
  /** #1391: the API's Staff/Auto category, derived from the type. */
  category?: 'staff' | 'auto';
  entity_type?: string | null;
  entity_id?: number | null;
  read_at: string | null;
  payload?: { title?: string; starts_at?: string; center_name?: string; space_name?: string; trainer_name?: string; sender_first_name?: string; icon?: string } | null;
  /** #3803: a Staff alert's sender; null for an Auto alert. */
  sender?: AlertSender | null;
}

interface MealItem { id: number; item_name: string; component_type: string; quantity: number | null; unit: string | null }
interface Meal extends MealImageFields { id: number; items: MealItem[]; meal_name: string }
interface NutritionDay { id: number; weekday: number; meals: Meal[] }
type NutritionGoal = NutritionGoalItem;
interface NutritionPlan { id: number; name: string; days: NutritionDay[]; goals: NutritionGoal[]; restrictions?: NutritionRestrictionItem[]; restrictions_frequency?: string | null }

const ALL_DAYS_WEEKDAY = 7;
/** #3490 — the Home summary's circles are small, beside a compact text row. */
const HOME_THUMBNAIL_SIZE = 36;

function todayWeekday() { return (new Date().getDay() + 6) % 7; } // 0=Mon..6=Sun

function greetingKey(): 'greeting_morning' | 'greeting_afternoon' | 'greeting_evening' {
  const hour = new Date().getHours();
  if (hour < 12) return 'greeting_morning';
  if (hour < 18) return 'greeting_afternoon';
  return 'greeting_evening';
}

export default function HomePage() {
  const { isSignedIn, isLoaded } = useAuth();
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations();
  const gymFormat = useGymFormatSettings();
  // #3951 stage 3 — a booking's time is read on the member's device clock.
  const eventFormat = useEventFormatSettings();
  const hasProductsImage = useSectionImageUrl('membership') !== null;
  const { apiFetch } = useApiClient();
  const { isLinked, loading: appLoading, member, supportMode, membersAppFeatures, appBranding, appBrandingResolved } = useApp();
  const { isImpersonating } = useImpersonation();
  const { flags: featureFlags } = useFeatureFlags();
  // Superadmins bypass member_web.* flags only in their native capacity — while
  // impersonating a member, visibility must reflect that member's own flags (#439).
  const featureEnabled = (key: string) => supportMode || isFeatureEnabled(featureFlags, key);

  const [nextBooking, setNextBooking] = useState<UpcomingBooking | null | undefined>(undefined);
  const [sameDayMore, setSameDayMore] = useState(0);
  const [membership, setMembership] = useState<Membership | null | undefined>(undefined);
  const [activeProducts, setActiveProducts] = useState(0);
  // #2744 — the global pending payment notice lives here, not on My Products.
  // #3286 — the candidates are kept as read, and the banner is decided on render
  // against the Pending Payment Product Set the cart card below already shows
  // (`undefined` until the card has read it, so the banner never flashes first).
  const [pendingCandidates, setPendingCandidates] = useState<{ pending: PendingMembership | null; requests: PendingRequest[] }>({ pending: null, requests: [] });
  const [cartPendingSetId, setCartPendingSetId] = useState<number | null | undefined>(undefined);
  const [serviceSessions, setServiceSessions] = useState(0);
  const [nutritionPlan, setNutritionPlan] = useState<NutritionPlan | null>(null);
  // #3545: the member's meal logs, read fresh on every visit so the Meals chip follows My Nutrition.
  const [mealLogs, setMealLogs] = useState<MealLog[]>([]);
  // #4762: each section's own progress answer, read on every visit so a donut follows what was just marked.
  const [progress, setProgress] = useState<{ training: SectionWeekProgress | null; nutrition: SectionWeekProgress | null; goals: GoalsOverallProgress | null }>({ training: null, nutrition: null, goals: null });
  const [alert, setAlert] = useState<NotificationItem | null>(null);
  const [loading, setLoading] = useState(true);
  // The server renders this page with Clerk not loaded (`isLoaded` false), but by
  // the time the client hydrates Clerk's script may already have loaded, so the
  // first client render took the signed-in branch while the HTML on screen was
  // the landing card: React reported #418/#423/#425, threw the server tree away
  // and rendered the whole root again, on every load of the Home. `hydrated` is
  // false on the server and on the client's first render, so both choose the same
  // branch, and the real state is read one commit later.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => { setHydrated(true); }, []);
  const authKnown = hydrated && isLoaded;

  async function load() {
    setLoading(true);
    try {
      const to = new Date();
      to.setDate(to.getDate() + 7);

      const [sessions, mship, notifs, nutrition, requests, logs, trainingWeek, nutritionWeek, goalsProgress] = await Promise.all([
        apiFetch<UpcomingBooking[]>(`/me/schedule?to=${to.toISOString()}`),
        apiFetch<{ membership: Membership | null; active_products_count?: number; professional_service_sessions?: number; pending_membership?: PendingMembership | null }>('/me/membership').catch(() => ({ membership: null, active_products_count: 0, professional_service_sessions: 0, pending_membership: null })),
        apiFetch<{ items: NotificationItem[] }>('/me/notifications?limit=5').catch(() => ({ items: [] })),
        apiFetch<{ plan: NutritionPlan | null }>('/me/nutrition-plan').catch(() => ({ plan: null })),
        apiFetch<PendingRequest[]>('/me/payment-requests').catch(() => []),
        apiFetch<MealLog[]>('/me/nutrition-logs').catch(() => [] as MealLog[]),
        apiFetch<SectionWeekProgress>('/me/training-progress').catch(() => null),
        apiFetch<SectionWeekProgress>('/me/nutrition-progress').catch(() => null),
        apiFetch<GoalsOverallProgress>('/me/personal-goals').catch(() => null),
      ]);

      const booked = sessions.filter(
        (s) => s.my_booking_status === 'booked' || s.my_booking_status === 'pre_booked' || s.my_booking_status === 'waitlisted',
      );
      setNextBooking(booked[0] ?? null);
      setSameDayMore(
        booked[0]
          ? booked.filter((b) => eventDayKey(b.starts_at) === eventDayKey(booked[0].starts_at)).length - 1
          : 0,
      );
      setMembership(mship.membership);
      setPendingCandidates({ pending: mship.pending_membership ?? null, requests });
      setActiveProducts(mship.active_products_count ?? 0);
      setServiceSessions(mship.professional_service_sessions ?? 0);
      setAlert(notifs.items.find((n) => n.read_at === null) ?? null);
      setNutritionPlan(nutrition.plan);
      setMealLogs(logs);
      setProgress({ training: trainingWeek, nutrition: nutritionWeek, goals: goalsProgress });
    } catch {
      // non-fatal: dashboard degrades gracefully
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (appLoading) return;
    if (!isLinked) {
      setLoading(false);
      return;
    }
    load();
  }, [appLoading, isLinked]);

  const [nextBookingExpanded, setNextBookingExpanded] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  // #2476 — the very DELETE My Bookings calls; its eligibility rule is the API's
  // (`can_cancel`), and the card and the dialog are re-read afterwards.
  async function cancelNextBooking() {
    if (!nextBooking?.my_booking_id) return;
    setCancelBusy(true);
    try {
      await apiFetch(`/me/bookings/${nextBooking.my_booking_id}`, { method: 'DELETE' });
      setConfirmCancelOpen(false);
      setNextBookingExpanded(false);
      await load();
    } catch {
      setConfirmCancelOpen(false);
    } finally {
      setCancelBusy(false);
    }
  }
  // The cart card is mounted only for a linked member with My Products on; where it
  // is not, it shows no checkout and nothing waits for it.
  const cartMounted = !!member && featureEnabled('member_web.my_membership');
  const pendingPayment = cartMounted && cartPendingSetId === undefined
    ? null
    : homePendingPayment(pendingCandidates.pending, pendingCandidates.requests, cartPendingSetId ?? null);

  // #3946 — the date and time in the gym's own convention, as My Bookings shows them.
  const nextBookingWhen = (b: UpcomingBooking) =>
    `${formatGymDate(b.starts_at, eventFormat)} · ${formatGymTime(b.starts_at, eventFormat)} – ${formatGymTime(b.ends_at, eventFormat)}`;
  const nextBookingNotice = nextBooking?.my_booking_id && nextBooking.can_cancel !== undefined
    ? cancellationNoticeKey({ can_cancel: nextBooking.can_cancel, cancellation_block: nextBooking.cancellation_block ?? null, professional_service: !!nextBooking.professional_service })
    : null;

  function goToBookings() { router.push(`/${locale}/schedule`); }

  // Clerk's state is not known yet (always the case on the server and on the
  // first client render): a bare placeholder, never the signed-out landing. The
  // landing carries the brand and a sign-in prompt, and a member who is signed in
  // used to see it flash on every load before their own screen arrived.
  if (!authKnown) {
    return <main style={styles.container}><p style={styles.hint}>…</p></main>;
  }

  // Which app this is decides whose brand the landing shows; a gym's own app must
  // not flash the platform's first (#4631).
  if (!isSignedIn && !appBrandingResolved) {
    return <main style={styles.container}><p style={styles.hint}>…</p></main>;
  }

  // Not signed in — show landing
  if (!isSignedIn && !appLoading) {
    const landingBrand = publicAppBrand();
    return (
      <main style={styles.center}>
        <div style={styles.landingCard}>
          {/* The brand the deployment configures (#1114), never a locale literal. */}
          {/* In a gym's own app the brand is the gym's (#4631). */}
          {appBranding ? (
            <div style={{ marginBottom: 24 }}><GymAppHeader branding={appBranding} subtitle={t('home.subtitle')} /></div>
          ) : (
            <>
              {landingBrand && <h1 style={styles.landingTitle}>{landingBrand}</h1>}
              <p style={styles.landingSubtitle}>{t('home.subtitle')}</p>
            </>
          )}
          <button style={styles.btnPrimary} onClick={() => router.push(`/${locale}/sign-in`)}>
            {t('home.sign_in')}
          </button>
          <p style={styles.hint}>{t('home.hint')}</p>
        </div>
      </main>
    );
  }

  // Signed in but not yet linked — let AppContext redirect
  if (appLoading) {
    return <main style={styles.container}><p style={styles.hint}>…</p></main>;
  }

  const firstName = member?.name?.split(' ')[0] ?? '';
  const todayMeals = nutritionPlan?.days
    .filter((d) => d.weekday === todayWeekday() || d.weekday === ALL_DAYS_WEEKDAY)
    .flatMap((d) => d.meals) ?? [];
  const mealsStatus = mealsCompletionStatus(todayMeals.map((m) => m.id), mealLogs, deviceToday());

  // Superadmin with no impersonation target has no member identity — /me/profile
  // is 403 and widgets would spin forever. Prompt them to impersonate instead (#415).
  if (supportMode) {
    return (
      <main style={styles.container}>
        <h1 style={styles.greeting}>{t('impersonation.home_prompt_title')}</h1>
        <section style={styles.section}>
          <div style={styles.card}>
            <p style={styles.hint}>{t('impersonation.home_prompt')}</p>
          </div>
        </section>
      </main>
    );
  }

  if (isImpersonating && !isLinked) {
    return (
      <main style={styles.container}>
        <section style={styles.section}>
          <div style={styles.card}>
            <p style={styles.hint}>{t('impersonation.error_profile')}</p>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main style={styles.container}>
      <h1 style={styles.greeting}>{t(`home.${greetingKey()}`, { name: firstName })}</h1>


      {/* #2744 — the one pending payment notice. Pay now opens the existing
          consent and checkout on My Products (`?pay=1`), so nothing is created here. */}
      {!loading && pendingPayment && featureEnabled('member_web.my_membership') && (
        <section style={styles.section}>
          <div style={styles.pendingPaymentCard} data-home-pending-payment>
            <div style={{ flex: '1 1 160px', minWidth: 0 }}>
              <p style={styles.pendingPaymentHeading}>{t('payment_banner.pending_heading')}</p>
              <p style={styles.pendingPaymentAmount}>{formatPaymentAmount(pendingPayment.amount, pendingPayment.currency, gymFormat) ?? pendingPayment.amount.toFixed(2)}</p>
            </div>
            <button type="button" style={primaryButtonStyle} onClick={() => router.push(`/${locale}${MEMBERSHIP_PATH}?${RETRY_PAYMENT_PARAM}=1`)}>
              {t('payment_banner.pay_now')}
            </button>
          </div>
        </section>
      )}

      {/* #2973 stage 1 — the cart card, the same cart My Products shows. */}
      {!loading && member && featureEnabled('member_web.my_membership') && (
        <section style={styles.section}>
          <MemberCart onPendingCheckout={setCartPendingSetId} />
        </section>
      )}

      {/* Alerts */}
      {!loading && alert && (
        <section style={styles.section}>
          {alert.category === 'staff' ? (
            // #4536 stage 2: a Staff alert reads here as it does on the Alerts
            // page — the sender's thumbnail, *Message from {name}* with the
            // Staff tag, the message icon and its sentence — and a Staff
            // booking alert opens its event (`alertEventPath()`); anything
            // else opens the Alerts list. An Auto alert keeps the warning card.
            <div
              style={styles.staffAlertCard}
              role="link"
              tabIndex={0}
              onClick={() => router.push(alertEventPath(locale, alert) ?? `/${locale}/notifications`)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  router.push(alertEventPath(locale, alert) ?? `/${locale}/notifications`);
                }
              }}
            >
              <AlertSenderIcon category="staff" sender={alert.sender ?? null} />
              <div style={styles.staffAlertBody}>
                <p style={styles.staffAlertLabel}>
                  <AlertTypeLabel alert={alert} />
                  <span style={styles.staffAlertTag}>{t('notifications.category_staff')}</span>
                </p>
                <AlertTitleLine alert={alert} />
                {alert.payload?.starts_at && (
                  <p style={styles.staffAlertWhen}>{formatGymDate(alert.payload.starts_at, eventFormat)} · {formatGymTime(alert.payload.starts_at, eventFormat)}</p>
                )}
              </div>
            </div>
          ) : (
          <div style={styles.alertCard} onClick={() => router.push(`/${locale}/notifications`)}>
            <p style={styles.alertTitle}>⚠️ {alertTypeLabel(t, alert.type)}</p>
            {alert.type === 'booking_reminder_2h' && (() => {
              const p = alert.payload;
              const parts = [
                p?.starts_at ? formatGymTime(p.starts_at, eventFormat) : null,
                p?.center_name,
                p?.space_name,
                p?.trainer_name ? t('home.reminder_trainer', { name: p.trainer_name }) : null,
              ].filter(Boolean);
              return parts.length > 0 ? <p style={styles.alertDetail}>{parts.join(' · ')}</p> : null;
            })()}
            <p style={styles.alertLink}>{t('home.alerts_view_all')} →</p>
          </div>
          )}
        </section>
      )}

      {/* Next booking */}
      {featureEnabled('member_web.my_bookings') && (
        <section style={styles.section}>
          <h2 style={styles.h2}>{t('home.next_booking')}</h2>
          {/* #1158 — the card paints the Theme's My Next Bookings artwork
              (`next_bookings`) behind the contents it always had; with no image
              it is the same Section Card surface as every other card. Its body
              is a structure of its own, so `nextBookingCard` keeps the block
              layout and left alignment it spells (the #1116 products-card
              rule), and the content stays above the image untouched. */}
          {loading ? (
            <MembersSectionCard slot="next_bookings" style={styles.nextBookingCard}><p style={styles.hint}>{t('home.loading')}</p></MembersSectionCard>
          ) : nextBooking ? (
            /* #3946 — the My Bookings card (`components/BookingCard.tsx`), over the
               Admin-configured `next_bookings` artwork; Cancel appears only once the
               card is expanded. #4369: the event description is not drawn on the
               card itself, only in the image preview and the detail dialog. */
            <MembersSectionCard slot="next_bookings"
              style={styles.nextBookingCardBody}
              onClick={() => setNextBookingExpanded((v) => !v)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setNextBookingExpanded((v) => !v); }
              }}
              role="button"
              tabIndex={0}
              aria-expanded={nextBookingExpanded}
            >
              <div style={bookingCardStyles.cardTop}>
                <BookingCardImage
                  src={nextBooking.class_type_image_url}
                  alt={nextBooking.class_type_name}
                  title={nextBooking.class_type_name}
                  description={nextBooking.class_type_description?.trim() || null}
                  renderDialog={(close) => (
                    <BookingDetailDialog
                      booking={{
                        ...nextBooking,
                        title: nextBooking.class_type_name,
                        whenLabel: nextBookingWhen(nextBooking),
                        description: nextBooking.class_type_description,
                        imageUrl: nextBooking.class_type_image_url,
                      }}
                      busy={cancelBusy}
                      onClose={close}
                      onCancel={() => { close(); setConfirmCancelOpen(true); }}
                    />
                  )}
                />
                <BookingCardSummary
                  timeLabel={nextBookingWhen(nextBooking)}
                  expanded={nextBookingExpanded}
                  name={nextBooking.class_type_name}
                  professionalService={!!nextBooking.professional_service}
                  meta={{
                    center: nextBooking.center_name,
                    space: nextBooking.location_type === 'online' ? t('member_schedule.location_online') : nextBooking.space_name,
                    trainer: nextBooking.trainer_name,
                    intensity: nextBooking.intensity_level,
                  }}
                  status={nextBooking.my_booking_status === 'waitlisted' ? (
                    <span style={bookingCardStyles.pillWait}>{t('member_schedule.waitlist_pos', { pos: nextBooking.my_waitlist_position ?? '?' })}</span>
                  ) : (
                    <span style={bookingCardStyles.pillBooked}>{t(nextBooking.my_booking_status === 'pre_booked' ? 'member_schedule.status_pre_booked' : 'member_schedule.status_booked')}</span>
                  )}
                >
                  {sameDayMore > 0 && (
                    <div style={bookingCardStyles.sub}>{t('home.more_bookings_that_day', { count: sameDayMore })}</div>
                  )}
                </BookingCardSummary>
              </div>
              <div style={bookingCardStyles.cardOptions}>
                <EventServicesList
                  services={nextBooking.professional_services}
                  bookedId={nextBooking.my_booking_id ? (nextBooking.my_professional_service_id ?? null) : null}
                  // #3965: the card's header already carries the booking's status pill.
                  showBookedChip={false}
                />
                {nextBookingExpanded && (
                  <>
                    <div style={bookingCardStyles.details}>
                      {(nextBooking.professional_services?.length ?? 0) === 0 && nextBooking.effective_capacity != null && (
                        <div style={bookingCardStyles.sub}>
                          {t('member_schedule.capacity_detail', { booked: nextBooking.booked_count ?? 0, capacity: nextBooking.effective_capacity })}
                        </div>
                      )}
                      {nextBooking.booked_on && (
                        <div style={bookingCardStyles.sub}>{t(BOOKED_ON_KEY, { date: `${formatGymDate(nextBooking.booked_on, eventFormat)} · ${formatGymTime(nextBooking.booked_on, eventFormat)}` })}</div>
                      )}
                    </div>
                    <div style={bookingCardStyles.actions} onClick={(e) => e.stopPropagation()}>
                      {nextBooking.my_booking_id && nextBooking.can_cancel ? (
                        <button type="button" style={bookingCardStyles.btnCancel} disabled={cancelBusy} onClick={() => setConfirmCancelOpen(true)}>
                          {cancelBusy ? '…' : t('member_schedule.cancel_booking')}
                        </button>
                      ) : nextBooking.my_booking_id && nextBookingNotice ? (
                        <div style={bookingCardStyles.cancelNotice}>
                          <strong>{t(CANCELLATION_NOTICE_TITLE_KEY)}</strong> {t(nextBookingNotice)}
                        </div>
                      ) : null}
                    </div>
                  </>
                )}
              </div>
            </MembersSectionCard>
          ) : (
            <MembersSectionCard slot="next_bookings" style={styles.nextBookingCard}>
              {/* #3245 — icon, message and Book now on one row, padded off the card's edge; it wraps on a narrow screen. */}
              <div style={styles.emptyBookingRow}>
                <span aria-hidden="true" style={styles.emptyBookingIcon}><ActivityMetaIcon name="calendar" size={24} /></span>
                <p style={styles.emptyBookingText}>{t('home.no_upcoming_booking')}</p>
                <button type="button" style={styles.emptyBookingButton} onClick={goToBookings}>
                  {t('home.book_now')}
                </button>
              </div>
            </MembersSectionCard>
          )}
        </section>
      )}


      {confirmCancelOpen && nextBooking?.my_booking_id && (
        <CancelBookingConfirmDialog
          busy={cancelBusy}
          familyBooking={isFamilyOnlyBooking(nextBooking.professional_services, nextBooking.my_professional_service_id)}
          onClose={() => setConfirmCancelOpen(false)}
          onConfirm={cancelNextBooking}
        />
      )}

      {/* #4762 — this week's progress, one donut per plan in force, and #4810 the goals' overall one; nothing when there is none. */}
      {!loading && <HomeWeekProgress donuts={homeDonuts(progress, featureEnabled)} />}

      {/* Today's Nutrition Plan — omitted entirely when there's nothing to show.
          #3490: one shared panel (no per-item cards, no dividers). Each meal is a
          small circular thumbnail beside its name, with its foods as one inline
          " + " line and no food thumbnails; goals and restrictions follow with
          circular thumbnails. A thumbnail opens the item's existing image dialog,
          and anywhere else on the panel opens My Nutrition. */}
      {/* #3565 / #4053 — shown only when the gym's settings turn it on (off by default). */}
      {!loading && showsTodaysNutritionPlanHome(membersAppFeatures) && todayMeals.length > 0 && (
        <section style={styles.section}>
          <h2 style={styles.h2}>{t('home.nutrition_today')}</h2>
          <div
            role="link"
            tabIndex={0}
            aria-label={t('home.nutrition_open')}
            style={styles.nutritionCard}
            onClick={(e) => {
              if (isCardNavigationClick(e.currentTarget, e.target as Node | null, e.defaultPrevented)) {
                router.push(`/${locale}/nutrition`);
              }
            }}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                router.push(`/${locale}/nutrition`);
              }
            }}
          >
            <div style={styles.mealsHeading}>
              <p style={styles.mealName}>{t('home.meals')}</p>
              <span style={statusPillStyle(mealsStatusTone(mealsStatus))}>{t(`nutrition.${mealsStatusKey(mealsStatus)}` as any)}</span>
            </div>
            {todayMeals.map((meal) => {
              const title = mealTitle(meal);
              return (
                <div key={meal.id} style={styles.mealRow}>
                  <MealThumbnail meal={meal} title={title} size={HOME_THUMBNAIL_SIZE} />
                  <div style={styles.mealText}>
                    <p style={styles.mealName}>{title}</p>
                    {meal.items.length > 0 && (
                      <p style={styles.mealFoods}>{meal.items.map((i) => i.item_name).join(' + ')}</p>
                    )}
                  </div>
                </div>
              );
            })}
            {nutritionPlan!.goals.length > 0 && (
              <div style={styles.summaryGroup}>
                <p style={styles.mealName}>{t('home.goals')}</p>
                <div style={styles.summaryItems}>
                  {/* The same slug translation and the same "1 l · Every day"
                      wording as My Nutrition (#932): the stored value is
                      `weight_loss`, not a label. */}
                  {nutritionPlan!.goals.map((g) => {
                    const name = goalLabel(t, g.item_name);
                    const detail = goalDetail(t, g);
                    return (
                      <div key={g.id} style={styles.summaryItem}>
                        <NutritionItemThumbnail name={name} detail={detail} imageUrl={g.image_url} size={HOME_THUMBNAIL_SIZE} />
                        <span style={styles.summaryItemText}>{[name, detail].filter(Boolean).join(' · ')}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {(nutritionPlan!.restrictions ?? []).length > 0 && (
              <div style={styles.summaryGroup}>
                <p style={styles.mealName}>{[t('nutrition.restrictions'), frequencyLabel(t, nutritionPlan!.restrictions_frequency)].filter(Boolean).join(' · ')}</p>
                <div style={styles.summaryItems}>
                  {nutritionPlan!.restrictions!.map((r) => (
                    <div key={r.id} style={styles.summaryItem}>
                      <NutritionItemThumbnail name={r.item_name} imageUrl={r.image_url} size={HOME_THUMBNAIL_SIZE} />
                      <span style={styles.summaryItemText}>{r.item_name}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Main navigation — each tile carries its own theme background image
          (#728) — plus My Products & Services, which since #1116 is a cell of
          this same grid rather than a full-width row underneath it: that is
          what puts it beside My Goals in the last row, at the tiles' own width,
          gap and (grid `stretch`) height, with no second grid and no layout of
          its own. */}
      <section style={styles.tileGrid}>
        {/* #4580: the calendar follows `calendar.calendar`, so a gym's Calendar module hides it. */}
        {featureEnabled('calendar.calendar') && (
          <NavTile slot="calendar" icon="📅" label={t('nav.calendar')} onClick={() => router.push(`/${locale}/calendar`)} />
        )}
        {featureEnabled('member_web.my_products') && (
          <NavTile slot="training" icon="🏋️" label={t('nav.training')} onClick={() => router.push(`/${locale}/training`)} />
        )}
        {featureEnabled('member_web.my_bookings') && (
          <NavTile slot="bookings" icon="🎟️" label={t('nav.bookings')} onClick={() => router.push(`/${locale}/schedule`)} />
        )}
        {featureEnabled('member_web.my_nutrition') && (
          <NavTile slot="nutrition" icon="🥗" label={t('nav.nutrition')} onClick={() => router.push(`/${locale}/nutrition`)} />
        )}
        {featureEnabled('member_web.my_goals') && (
          <NavTile slot="personal_goals" icon="🎯" label={t('nav.goals')} onClick={() => router.push(`/${locale}/goals`)} />
        )}

        {/* My Products & Services (#1116) — the same card, the same slot
            artwork, the same contents and the same destination as the
            My Membership card it replaces. Its body is a column so the status
            badge sits at the bottom right of a half-width cell instead of
            being squeezed beside a wrapping title. */}
        {featureEnabled('member_web.my_membership') && (
          <MembersSectionCard slot="membership" style={styles.productsTile} onClick={() => router.push(`/${locale}/membership`)} role="button" tabIndex={0}>
            {!hasProductsImage && <span style={styles.tileIcon}>🛍️</span>}
            <span style={styles.tileLabel}>{t('home.products_services')}</span>
            {/* #1218 — the plan and the product count sit left-aligned at the
                bottom of the card, under the title the tiles' own way. */}
            <div style={styles.productsInfo}>
              <p style={styles.bookingSub}>
                {loading
                  ? t('home.loading')
                  : membership
                    ? `${membership.plan_name ?? '—'} (${t(`membership.status.${membership.status}`)})`
                    : t('home.no_plan')}
              </p>
              {!loading && (
                <p style={styles.bookingSub}>{t('home.additional_products', { count: activeProducts })}</p>
              )}
              {!loading && (
                <p style={styles.bookingSub}>{t('home.professional_service_sessions', { count: serviceSessions })}</p>
              )}
            </div>
          </MembersSectionCard>
        )}
      </section>
    </main>
  );
}

function alertTypeLabel(t: ReturnType<typeof useTranslations>, type: string): string {
  try { return t(`notifications.type_${type}` as any); } catch { return type; }
}

/**
 * A navigation tile. It spells none of the five Section Cards text properties
 * (#1152): the label's colour, size and font and the content's two positions
 * are `MembersSectionCard`'s, read from the Theme, so `styles.tile` carries
 * only the box and `styles.tileLabel` only the weight.
 */
function NavTile({ slot, icon, label, onClick }: { slot: MemberBackgroundSlot; icon: string; label: string; onClick: () => void }) {
  // #982: the uploaded artwork is the tile's whole visual. When the theme
  // configures this slot the default emoji is not rendered at all — not over
  // the picture, not under it, and with no placeholder in its place — and the
  // tile keeps the height the icon used to give it so the artwork has the same
  // box to fill. A slot the theme does not configure renders exactly as it did
  // before: the default icon, and no `minHeight` of its own.
  const hasImage = useSectionImageUrl(slot) !== null;
  return (
    <MembersSectionCard
      slot={slot}
      as="button"
      style={hasImage ? { ...styles.tile, ...styles.tileWithImage } : styles.tile}
      onClick={onClick}
    >
      {!hasImage && <span style={styles.tileIcon}>{icon}</span>}
      <span style={styles.tileLabel}>{label}</span>
    </MembersSectionCard>
  );
}

const styles: Record<string, React.CSSProperties> = {
  center:          { minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: memberTheme.pageBackground, padding: 24 },
  landingCard:     { ...sectionCardStyle, borderRadius: 16, padding: '48px 40px', maxWidth: 400, width: '100%', textAlign: 'center', boxShadow: '0 2px 16px rgba(0,0,0,0.08)' },
  landingTitle:    { margin: '0 0 8px', fontSize: 32, fontWeight: 700, color: memberTheme.title1, fontFamily: memberTheme.title1Font },
  landingSubtitle: { margin: '0 0 32px', color: memberTheme.textMuted, fontSize: 16 },
  container:       { padding: 16, maxWidth: 720, margin: '0 auto' },
  greeting:        { margin: '8px 0 20px', fontSize: 24, fontWeight: 700, color: memberTheme.title1, fontFamily: memberTheme.title1Font },
  section:         { marginBottom: 20 },
  h2:              { margin: '0 0 10px', fontSize: 13, fontWeight: 700, color: memberTheme.title2, fontFamily: memberTheme.title2Font, textTransform: 'uppercase', letterSpacing: '0.05em' },
  card:            { ...sectionCardStyle, padding: '16px 18px', cursor: 'default' },
  nextBookingCard: { ...sectionCardStyle, padding: 0, overflow: 'hidden', cursor: 'default', display: 'block', textAlign: 'left' },
  // #3946: the shared booking card's surface; its body lays itself out from the top.
  nextBookingCardBody: { ...bookingCardStyles.card, marginBottom: 0, justifyContent: 'flex-start' },
  bookingSub:      { margin: '4px 0 0', fontSize: 13, color: memberTheme.textMuted },
  planName:        { margin: 0, fontSize: 17, fontWeight: 700, color: memberTheme.text },
  hint:            { color: memberTheme.textMuted, fontSize: 14, margin: '4px 0 12px' },
  emptyBookingRow:    { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12, padding: '16px 20px' },
  emptyBookingIcon:   { display: 'inline-flex', color: memberTheme.textMuted, flexShrink: 0 },
  emptyBookingText:   { color: memberTheme.textMuted, fontSize: 14, margin: 0, flex: '1 1 140px', minWidth: 0 },
  emptyBookingButton: { ...primaryButtonStyle, marginLeft: 'auto', flexShrink: 0 },
  btnPrimary:      { ...primaryButtonStyle, display: 'block', width: '100%', padding: '14px 0', fontSize: 16, fontWeight: 600, marginBottom: 16 },
  btnSecondary:    { ...secondaryButtonStyle, marginTop: 8, padding: '10px 18px', fontSize: 14, fontWeight: 600 },
  alertCard:       { ...noticeStyle('warning'), borderRadius: 12, padding: '14px 18px', cursor: 'pointer' },
  pendingPaymentCard: { ...noticeStyle('warning'), borderRadius: 12, padding: '14px 18px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  pendingPaymentHeading: { margin: 0, fontSize: 14, fontWeight: 600, color: 'inherit' },
  pendingPaymentAmount: { margin: '4px 0 0', fontSize: 20, fontWeight: 700, fontVariantNumeric: 'tabular-nums' },
  alertTitle:      { margin: 0, fontSize: 15, fontWeight: 700, color: 'inherit' },
  alertDetail:     { margin: '4px 0 0', fontSize: 13, color: 'inherit' },
  alertLink:       { margin: '6px 0 0', fontSize: 13, fontWeight: 600, color: 'inherit' },
  // #4536 stage 2: a Staff alert on the Section Card surface, as on Alerts.
  staffAlertCard:  { ...sectionCardStyle, borderRadius: 12, padding: '12px 14px', cursor: 'pointer', display: 'flex', alignItems: 'flex-start', gap: 12 },
  staffAlertBody:  { flex: 1, minWidth: 0 },
  staffAlertLabel: { margin: '0 0 4px', fontSize: 12, fontWeight: 600, color: memberTheme.primaryButton, textTransform: 'uppercase', letterSpacing: '0.04em' },
  staffAlertTag:   { marginLeft: 8, fontSize: 10, fontWeight: 600, color: memberTheme.textMuted, textTransform: 'uppercase', letterSpacing: '0.04em' },
  staffAlertWhen:  { margin: '2px 0 0', fontSize: 13, color: memberTheme.textMuted },
  mealsHeading:    { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  nutritionCard:   { ...sectionCardStyle, padding: '12px 16px', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'stretch', textAlign: 'left', gap: 10 },
  mealRow:         { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 },
  mealText:        { minWidth: 0, flex: '1 1 auto' },
  mealName:        { margin: 0, fontSize: 14, fontWeight: 700, color: memberTheme.text },
  mealFoods:       { margin: '2px 0 0', fontSize: 13, color: memberTheme.textMuted, overflowWrap: 'anywhere' },
  summaryGroup:    { display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 2 },
  summaryItems:    { display: 'flex', flexWrap: 'wrap', gap: '6px 14px' },
  summaryItem:     { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
  summaryItemText: { fontSize: 13, color: memberTheme.textMuted },
  tileGrid:        { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 20 },
  tile:            { ...sectionCardStyle, gap: 8, padding: '24px 8px', cursor: 'pointer' },
  productsTile:    { ...sectionCardStyle, gap: 8, padding: '24px 8px', cursor: 'pointer' },
  productsInfo:    { marginTop: 'auto', paddingTop: 10, textAlign: 'left', alignSelf: 'stretch' },
  tileIcon:        { fontSize: 32 },
  tileWithImage:   { minHeight: 110 },
  tileLabel:       { fontWeight: 600 },
};
