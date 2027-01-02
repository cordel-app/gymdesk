'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { PromotionImageModal } from '../promotions/PromotionImageModal';
import { useUser } from '@clerk/nextjs';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { canWriteFeature, canWriteModule, gymRoles } from '@/config/permissions';
import { MemberCommunicationModal, type CommunicationDraft } from '../members/MemberCommunicationModal';
import { ClassCommunicationModal } from '../calendar/ClassCommunicationModal';
import { MassCommunicationModal } from './MassCommunicationModal';
import { ReminderDetailsModal, ReminderDueWarning, ReminderFormModal, useReminderDueText } from '@/components/home/ReminderModals';
import { CommunicationIcon } from '@/components/communicationIcons';
import { retryProgressLabel } from '@/lib/retryProgress';
import type { StaffReminder } from '@/lib/staffReminders';
import { MembershipTrendsModal } from '@/components/home/MembershipTrendsModal';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { formatGymAmount, formatGymDate, formatGymDateOnly, formatGymNumber, formatGymTime } from '@/lib/gymFormat';
import { primaryBtnSmall } from '@/components/ui';
import {
  Avatar, CountBadge, HomeHeader, HomeTone, METRIC_ICONS, Panel, SummaryCard, ToneIcon, cardsGrid, homeCardsGrid, homeFocusCss, linkStyle, rowStyle as row,
} from '@/components/home/HomeParts';
import { PlatformStatusCard } from '@/components/home/PlatformStatusCard';
import { StatusBadge } from '@/components/StatusBadge';
import { TrialGuestChip, TrialGuestRemarks } from '@/components/TrialGuest';
import { mandatoryStatusKey, mandatoryStatusTone } from '../members/mandatoryProductsView';
import { billingEventStatusLabelKey } from '../payments/billing-events/billingEventStatusLabel';
import { BILLING_EVENTS_ERROR_TEXT } from '../payments/billing-events/billingEventTableChrome';
import { InlineStyle } from '@/components/InlineStyle';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useToast } from '@/components/Toast';
import { secondaryBtnSmall, cardMutedTextStyle as mutedTextStyle } from '@/components/formChrome';
import { HomeClassAttendees, HomeClassCancel, type AttendeesMode } from '@/components/home/HomeClassAttendees';
import { CalendarClockIcon, CheckIcon, ListIcon, XCircleIcon, ClipboardCheckIcon, ContactsIcon, LightningIcon, MegaphoneIcon, PlusIcon, UserPlusIcon, WalletIcon, ArrowRightIcon } from '@/components/home/HomeIcons';
import { CalendarIcon, CreditCardIcon, UsersIcon, DumbbellIcon, BuildingIcon } from '@/components/icons/NavIcons';
import { DeliverModal, useMerchandiseDelivery } from '@/components/merchandise/MerchandiseDelivery';
import { SortableItem, SortableItems } from '@/components/SortableItems';
import {
  DEFAULT_HOME_CARD_ORDER, type HomeCardKey, applyVisibleOrder, homeCardId, homeCardKeyOf, homeCardOrderStorageKey, readHomeCardOrder, writeHomeCardOrder,
} from '@/lib/homeCardOrder';
import { deliveredOverTotal, deliveryBadgeStatus, deliveryStatusLabelKey, isDeliveryStatus, merchandiseOriginLabelKey } from '@/lib/merchandiseDelivery';
import {
  HomeData, type HomeMerchandiseRow, homeMerchandiseRows, TASK_ACTION_KEY, canStartClass, withoutWelcomedMember, editClassHref, memberHref, orderedTasks, pendingBillingEventsText, pendingEventHref, quickActionHref, taskHref, taskSampleHref, taskSampleLabel,
  type HomeTaskKey, type QuickActionKey,
} from '@/lib/homeDashboard';

// #1367 / #1754 — Home. One request (`GET /dashboard/home`) feeds every section
// and always describes today in the gym's zone (no date navigation). Sections
// the caller's role may not read are absent from the response and therefore
// from the page.

const TASK_ICON: Record<HomeTaskKey, ReactNode> = {
  events_without_space: <CalendarIcon size={16} />,
  events_without_trainer: <UsersIcon size={16} />,
  welcome_new_members: <UserPlusIcon size={16} />,
  access_to_review: <UsersIcon size={16} />,
  prebookings_released: <CalendarClockIcon size={16} />,
  prebookings_without_balance: <CalendarClockIcon size={16} />,
  events_with_waitlist: <CalendarClockIcon size={16} />,
  payments_with_issues: <CreditCardIcon size={16} />,
};

const QUICK_ICON: Record<QuickActionKey, ReactNode> = {
  add_member: <UserPlusIcon size={16} />,
  manage_member: <UsersIcon size={16} />,
  view_reminders: <ListIcon size={16} />,
  review_payments: <CreditCardIcon size={16} />,
};

const TASK_TONE: Record<HomeTaskKey, HomeTone> = {
  events_without_space: 'classes',
  events_without_trainer: 'classes',
  welcome_new_members: 'growth',
  access_to_review: 'members',
  prebookings_released: 'members',
  prebookings_without_balance: 'members',
  events_with_waitlist: 'classes',
  payments_with_issues: 'payments',
};

export default function HomePage() {
  const t = useTranslations('home');
  const tm = useTranslations('members');
  const tr = useTranslations();
  const locale = useLocale();
  const { apiFetch } = useApiClient();
  const { activeGymId, activeGym, isSuperadmin } = useGym();
  const { flags: featureFlags } = useFeatureFlags();
  const motivationalSentence = ((activeGym?.theme?.tokens as { motivationalSentence?: unknown } | undefined)?.motivationalSentence);
  const sentence = typeof motivationalSentence === 'string' ? motivationalSentence.trim() : '';
  const [imageFor, setImageFor] = useState<{ id: number; name: string; image_url?: string | null; image_thumbnail_url?: string | null } | null>(null);
  const [welcomeFor, setWelcomeFor] = useState<{ id: number; name: string } | null>(null);
  // #3801: the gym's Default Welcome Message, read (in the request locale) each
  // time the modal opens; `undefined` while loading, `null` when unavailable.
  const [welcomeDraft, setWelcomeDraft] = useState<CommunicationDraft | null | undefined>(undefined);
  useEffect(() => {
    if (!welcomeFor) { setWelcomeDraft(undefined); return; }
    let cancelled = false;
    (async () => {
      try {
        const d = (await apiFetch('/welcome-message')) as CommunicationDraft;
        if (!cancelled) setWelcomeDraft(d);
      } catch {
        if (!cancelled) setWelcomeDraft(null);
      }
    })();
    return () => { cancelled = true; };
  }, [welcomeFor, apiFetch]);
  // #3800: Ignore marks the member welcomed (the same PUT a sent welcome uses).
  const [ignoreFor, setIgnoreFor] = useState<{ id: number; name: string } | null>(null);
  const [ignoring, setIgnoring] = useState(false);
  const { toast } = useToast();
  const [messageClass, setMessageClass] = useState<{ id: number; name: string } | null>(null);
  const tc = useTranslations('calendar');
  const [attendeesFor, setAttendeesFor] = useState<{ id: number; name: string; mode: AttendeesMode; hasService?: boolean } | null>(null);
  const [cancelFor, setCancelFor] = useState<{ id: number; name: string; hasEnded: boolean } | null>(null);
  const { canWrite: canWriteCalendar } = useModuleAccess('CALENDAR');
  const { canWrite: canMessageClass } = useModuleAccess('CALENDAR', 'calendar.staff_communications');
  const canWriteMembers = isSuperadmin || (activeGym?.role != null && canWriteModule(gymRoles(activeGym), 'MEMBERS'));
  const classMessagingOn = canMessageClass && featureFlags['calendar.staff_communications'] !== false && featureFlags['calendar'] !== false;
  // Same gate as Members → ⋮ → Send communication, plus MEMBERS write because a
  // sent welcome also stamps `welcomed_at` (PUT /members/:id/welcomed).
  const canWelcomeHere = (isSuperadmin
    || (activeGym?.role != null
      && canWriteFeature(gymRoles(activeGym), 'MEMBERS', 'membership.staff_communications')
      && canWriteModule(gymRoles(activeGym), 'MEMBERS')))
    && featureFlags['membership.staff_communications'] !== false;
  // #3562: the bulk send is gated exactly as the one-Member send it reuses.
  const canMassMessage = (isSuperadmin
    || (activeGym?.role != null && canWriteFeature(gymRoles(activeGym), 'MEMBERS', 'membership.staff_communications')))
    && featureFlags['membership.staff_communications'] !== false;
  const [massOpen, setMassOpen] = useState(false);
  const trm = useTranslations('reminders');
  const reminderDueText = useReminderDueText();
  const [newReminder, setNewReminder] = useState(false);
  const [reminderDetails, setReminderDetails] = useState<StaffReminder | null>(null);
  const [closingReminder, setClosingReminder] = useState<number | null>(null);
  // #4281: the New members card opens the monthly membership trend.
  const [trendsOpen, setTrendsOpen] = useState(false);
  const closeTrends = useCallback(() => setTrendsOpen(false), []);
  // #4206 stage 2 — Home → Merchandise's Deliver, the same modal and workflow as the member's `⋮`.
  const deliveryWrites = useMerchandiseDelivery();
  const [delivering, setDelivering] = useState<HomeMerchandiseRow | null>(null);
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [deliverError, setDeliverError] = useState<string | null>(null);
  const { user } = useUser();
  // #4279: the user's own card order, per gym, kept in this browser.
  const cardOrderKey = user?.id && activeGymId ? homeCardOrderStorageKey(user.id, activeGymId) : null;
  const [cardOrder, setCardOrder] = useState<HomeCardKey[]>([...DEFAULT_HOME_CARD_ORDER]);
  useEffect(() => {
    setCardOrder(cardOrderKey ? readHomeCardOrder(cardOrderKey) : [...DEFAULT_HOME_CARD_ORDER]);
  }, [cardOrderKey]);
  const fmt = useGymFormatSettings();
  const [data, setData] = useState<HomeData | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!activeGymId) return;
    setLoading(true);
    setError(false);
    try {
      const res = await apiFetch<HomeData>('/dashboard/home');
      setData(res);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [activeGymId, apiFetch]);

  useEffect(() => { load(); }, [activeGymId]); // eslint-disable-line react-hooks/exhaustive-deps

  // #4746: Done and Delete act at once, with no confirmation. A 404 is a reminder
  // another recipient closed first, so it leaves the card just the same.
  async function closeReminder(id: number, action: 'done' | 'delete') {
    if (closingReminder !== null) return;
    setClosingReminder(id);
    try {
      if (action === 'done') await apiFetch(`/staff-reminders/${id}/done`, { method: 'POST' });
      else await apiFetch(`/staff-reminders/${id}`, { method: 'DELETE' });
      setData((d) => (d ? { ...d, reminders: d.reminders.filter((r) => r.id !== id) } : d));
    } catch (err: any) {
      if (err?.status === 404) setData((d) => (d ? { ...d, reminders: d.reminders.filter((r) => r.id !== id) } : d));
      else toast(trm('error_action'));
    } finally {
      setClosingReminder(null);
    }
  }

  async function submitDelivery(body: object) {
    if (!delivering || deliveryBusy) return;
    setDeliveryBusy(true);
    const errKey = await deliveryWrites.deliverAt(delivering.delivery_path, body);
    setDeliveryBusy(false);
    if (errKey) { setDeliverError(errKey); if (errKey === 'delivery_error_changed') load(); return; }
    setDelivering(null);
    load();
  }

  const name = user?.firstName ?? user?.fullName ?? null;
  const tasks = data ? orderedTasks(data.tasks) : [];
  const reminders = data?.reminders ?? [];
  const taskCount = tasks.length + reminders.length;
  const c = data?.cards;
  const quickActions: { key: QuickActionKey }[] = [
    ...(data?.access.members && canWriteMembers ? [{ key: 'add_member' as const }] : []),
    ...(data?.access.members ? [{ key: 'manage_member' as const }] : []),
    ...(data?.access.payments ? [{ key: 'review_payments' as const }] : []),
  ];

  const quickLink = (key: QuickActionKey) => (
    <Link key={key} href={quickActionHref(key, locale)} data-testid={`home-quick-${key}`}
      style={{ ...primaryBtnSmall(), textDecoration: 'none', textAlign: 'center', display: 'block', boxSizing: 'border-box', padding: '10px 12px' }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>{QUICK_ICON[key]}{t(`quick_${key}`)}</span>
    </Link>
  );

  const classMinutes = (k: { starts_at: string; ends_at: string }) =>
    Math.max(1, Math.round((new Date(k.ends_at).getTime() - new Date(k.starts_at).getTime()) / 60000));

  // #4279: Home's rearrangeable cards, keyed so the stored order decides where each one renders.
  const merchandiseVisible = !!(data && (data.merchandise_deliveries || data.plan_merchandise_deliveries));
  const cardVisible: Record<HomeCardKey, boolean> = {
    tasks: !!data,
    pending_payments: !!data?.problem_billing_events,
    unpaid_mandatory: !!data?.unpaid_mandatory_products,
    classes: !!data?.classes,
    merchandise: merchandiseVisible,
    latest_members: !!data?.latest_members,
  };
  const visibleCards = cardOrder.filter((key) => cardVisible[key]);
  const visibleCardIds = visibleCards.map(homeCardId);
  const reorderCards = (ids: number[]) => {
    const next = applyVisibleOrder(cardOrder, ids.map(homeCardKeyOf).filter((k): k is HomeCardKey => k !== null));
    setCardOrder(next);
    if (cardOrderKey) writeHomeCardOrder(cardOrderKey, next);
  };
  const renderCard = (key: HomeCardKey, handle: ReactNode): ReactNode => {
    if (!data) return null;
    switch (key) {
      case 'tasks': return (
            <Panel handle={handle} title={t('tasks_title')} icon={<ClipboardCheckIcon size={18} />} ariaLabel={t('tasks_title')}
              aside={<span data-testid="home-task-count"><CountBadge count={taskCount} tone={taskCount ? 'payments' : 'growth'} /><span style={{ ...mutedTextStyle, marginLeft: 8 }}>{t('tasks_count', { count: taskCount })}</span></span>}>
              {taskCount === 0 ? (
                <p style={{ ...mutedTextStyle, margin: 0, display: 'flex', alignItems: 'center', gap: 10 }} data-testid="home-all-clear">
                  <ToneIcon tone="growth" size={32}><CheckIcon size={18} /></ToneIcon>{t('tasks_all_clear')}
                </p>
              ) : tasks.map((task) => (
                <div key={task.key} data-testid={`home-task-${task.key}`}>
                  {task.key === 'welcome_new_members' && canWelcomeHere && task.samples && task.samples.length > 0 ? (
                    <>
                      <div className="gd-home-row" style={row}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <ToneIcon tone={TASK_TONE[task.key]} size={32}>{TASK_ICON[task.key]}</ToneIcon>
                          <CountBadge count={task.count} tone={TASK_TONE[task.key]} />
                          <div>{t(`task_${task.key}`, { count: task.count, people: 0 })}</div>
                        </div>
                      </div>
                      {task.samples.map((s) => (
                        <div key={s.id} className="gd-home-row" style={{ ...row, borderTop: 0, paddingTop: 4 }} data-testid={`home-welcome-${s.id}`}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                            {s.image_thumbnail_url || s.image_url ? (
                              <button type="button" onClick={() => setImageFor(s)} aria-label={s.name} data-testid={`home-welcome-photo-${s.id}`}
                                style={{ padding: 0, border: 0, background: 'none', cursor: 'zoom-in', borderRadius: '50%', display: 'inline-flex' }}>
                                <Avatar name={s.name} src={s.image_thumbnail_url ?? s.image_url ?? null} />
                              </button>
                            ) : <Avatar name={s.name} src={null} />}
                            <Link href={memberHref(s.id, locale)} style={{ color: 'inherit', fontWeight: 600 }}>{s.name}</Link>
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
                            <button type="button" style={primaryBtnSmall()} onClick={() => setWelcomeFor(s)}>{t(TASK_ACTION_KEY[task.key])}</button>
                            {canWriteMembers && (
                              <button type="button" style={secondaryBtnSmall} onClick={() => setIgnoreFor(s)} data-testid={`home-welcome-ignore-${s.id}`}>{t('action_ignore')}</button>
                            )}
                          </div>
                        </div>
                      ))}
                    </>
                  ) : (
                    <div className="gd-home-row" style={row}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                        <ToneIcon tone={TASK_TONE[task.key]} size={32}>{TASK_ICON[task.key]}</ToneIcon>
                          <CountBadge count={task.count} tone={TASK_TONE[task.key]} />
                        <div>
                          <div>{t(`task_${task.key}`, { count: task.count, people: task.secondary ?? 0 })}</div>
                          {task.samples && task.samples.length > 0 && (
                            <div style={{ fontSize: 12, marginTop: 2 }}>
                              {task.samples.map((s, i) => (
                                <span key={`${s.id}-${i}`}>
                                  {i > 0 && ', '}
                                  <Link href={taskSampleHref(task.key, s.id, locale)} style={{ color: 'inherit' }}>{taskSampleLabel(s)}</Link>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      <Link href={taskHref(task.key, locale)} className="gd-home-link" style={linkStyle}>{t(TASK_ACTION_KEY[task.key])} <ArrowRightIcon size={14} /></Link>
                    </div>
                  )}
                </div>
              ))}
              {reminders.map((r) => (
                <div key={`reminder-${r.id}`} className="gd-home-row" style={{ ...row, flexWrap: 'wrap' }} data-testid={`home-reminder-${r.id}`}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: 1 }}>
                    <ToneIcon tone="neutral" size={32}>{r.icon ? <CommunicationIcon id={r.icon} size={18} /> : <ClipboardCheckIcon size={16} />}</ToneIcon>
                    <button type="button" onClick={() => setReminderDetails(r)}
                      style={{ minWidth: 0, padding: 0, border: 0, background: 'none', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer', overflowWrap: 'anywhere' }}>
                      {r.summary}
                      {/* #4809: a reminder with no end date shows no date line. */}
                      {r.due_date && (
                        <span style={{ ...mutedTextStyle, display: 'block', fontSize: 12, marginTop: 2 }} data-testid={`home-reminder-due-${r.id}`}>
                          {trm('label_due')}: {reminderDueText(r)}
                        </span>
                      )}
                    </button>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end' }}>
                    <button type="button" style={primaryBtnSmall()} disabled={closingReminder !== null} onClick={() => closeReminder(r.id, 'done')}>{trm('done')}</button>
                    <button type="button" style={secondaryBtnSmall} disabled={closingReminder !== null} onClick={() => closeReminder(r.id, 'delete')}>{trm('delete')}</button>
                    {r.is_due && <ReminderDueWarning />}
                  </div>
                </div>
              ))}
            </Panel>
      );
      case 'pending_payments': return data.problem_billing_events && (
              <Panel handle={handle} title={t('pending_title')} icon={<WalletIcon size={18} />} testId="home-pending-payments"
                aside={<strong style={{ fontSize: 22 }} data-testid="home-pending-count">{data.problem_billing_events.count}</strong>}
                footer={data.problem_billing_events.count > data.problem_billing_events.events.length ? (
                  <Link href={taskHref('payments_with_issues', locale)} className="gd-home-link" style={linkStyle}>{t('pending_view_all', { count: data.problem_billing_events.count })}</Link>
                ) : undefined}>
                {pendingBillingEventsText(data.problem_billing_events.count, data.problem_billing_events.events.length).subtitle && (
                  <p style={{ ...mutedTextStyle, margin: '0 0 8px' }}>{t('pending_sub', { count: data.problem_billing_events.count })}</p>
                )}
                {pendingBillingEventsText(data.problem_billing_events.count, data.problem_billing_events.events.length).empty ? (
                  <p style={{ ...mutedTextStyle, margin: 0 }}>{t('pending_empty')}</p>
                ) : data.problem_billing_events.events.map((e) => {
                  // #4208: each problem Billing Event on its own, labelled as the Billing Events area labels it.
                  const statusKey = billingEventStatusLabelKey({ status: e.status, event_type: '' });
                  return (
                    <div key={e.billing_event_id} className="gd-home-row" style={{ ...row, flexWrap: 'wrap' }} data-testid={`home-pending-event-${e.billing_event_id}`}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <Link href={memberHref(e.member_id, locale, 'profile')} style={{ color: 'inherit', fontWeight: 600 }}>{e.member_name ?? `#${e.member_id}`}</Link>
                        <Link href={pendingEventHref(e.payer_member_id ?? e.member_id, e.billing_event_id, locale)}
                          aria-label={t('pending_event_open', { id: e.billing_event_id })}
                          style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'inherit', textDecoration: 'none' }}>
                          <span style={mutedTextStyle}>#{e.billing_event_id} · {t('pending_event_due', { date: formatGymDateOnly(e.billing_date, fmt) })}</span>
                          {e.max_retries != null && <span style={mutedTextStyle}>{t('pending_event_attempts', { progress: retryProgressLabel(e) })}</span>}
                        </Link>
                        {/* #4915: outside the link, whose aria-label would hide it; it wraps, so a long one is read in full. */}
                        {e.failure_message && (
                          <div style={{ marginTop: 2, fontSize: 12, color: BILLING_EVENTS_ERROR_TEXT, overflowWrap: 'anywhere' }}
                            data-testid={`home-pending-event-failure-${e.billing_event_id}`}>{e.failure_message}</div>
                        )}
                      </div>
                      <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{formatGymAmount(e.amount, fmt)}</strong>
                      {statusKey && <StatusBadge status={e.status} label={tr(statusKey as any)} />}
                    </div>
                  );
                })}
              </Panel>
      );
      case 'unpaid_mandatory': return data.unpaid_mandatory_products && (
              <Panel handle={handle} title={t('mandatory_title')} icon={<WalletIcon size={18} />} testId="home-unpaid-mandatory"
                aside={<strong style={{ fontSize: 22 }} data-testid="home-unpaid-mandatory-count">{data.unpaid_mandatory_products.count}</strong>}>
                <p style={{ ...mutedTextStyle, margin: '0 0 8px' }}>{t('mandatory_sub', { count: data.unpaid_mandatory_products.count })}</p>
                {data.unpaid_mandatory_products.items.length === 0 ? (
                  <p style={{ ...mutedTextStyle, margin: '12px 0 0' }}>{t('mandatory_empty')}</p>
                ) : data.unpaid_mandatory_products.items.map((i) => (
                  <div key={i.member_id} className="gd-home-row" style={{ ...row, justifyContent: 'flex-start', alignItems: 'flex-start' }}
                    data-testid={`home-unpaid-mandatory-${i.member_id}`}>
                    <Avatar name={i.name} src={i.image_thumbnail_url} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <Link href={memberHref(i.member_id, locale)} style={{ color: 'inherit', fontWeight: 600 }}>{i.name}</Link>
                      {i.products.map((p) => (
                        <div key={p.product_id} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' }}
                          data-testid={`home-unpaid-mandatory-${i.member_id}-${p.product_id}`}>
                          <span style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)' }}>{p.product_name}</span>
                          <StatusBadge status={mandatoryStatusTone(p.status)} label={tm(mandatoryStatusKey(p.status) as any)} />
                          {p.payment_status && (
                            <StatusBadge status={p.payment_status} label={t(`mandatory_status_${p.payment_status}`)} />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </Panel>
      );
      case 'merchandise': {
        // #4206 stage 4: purchases and plan grants (one row per beneficiary) in one list.
        const merchRows = homeMerchandiseRows(data, locale);
        return (
              <Panel handle={handle} title={t('merchandise_title')} icon={<WalletIcon size={18} />} testId="home-merchandise"
                aside={<strong style={{ fontSize: 22 }} data-testid="home-merchandise-count">{merchRows.length}</strong>}>
                <p style={{ ...mutedTextStyle, margin: '0 0 8px' }}>{t('merchandise_sub')}</p>
                {merchRows.length === 0 ? (
                  <p style={{ ...mutedTextStyle, margin: '12px 0 0' }}>{t('merchandise_empty')}</p>
                ) : merchRows.map((d) => {
                  const statusKey = deliveryStatusLabelKey(d.delivery_status);
                  return (
                    <div key={d.key} className="gd-home-row" style={{ ...row, flexWrap: 'wrap' }} data-testid={`home-merchandise-${d.key}`}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <Link href={memberHref(d.member_id, locale)} style={{ color: 'inherit', fontWeight: 600 }}>{d.member_name}</Link>
                        <div style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)' }}>
                          {d.product_name} · {t(merchandiseOriginLabelKey(d.origin) as any)}
                          {d.date ? ` · ${formatGymDate(d.date, fmt)}` : ''}
                        </div>
                      </div>
                      <strong style={{ fontVariantNumeric: 'tabular-nums' }} title={t('merchandise_quantity_title')}>{deliveredOverTotal(d)}</strong>
                      {statusKey && isDeliveryStatus(d.delivery_status) && (
                        <StatusBadge status={deliveryBadgeStatus(d.delivery_status)} label={tm(statusKey as any)} />
                      )}
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {canWriteMembers && (
                          <button type="button" style={primaryBtnSmall()} data-testid={`home-merchandise-deliver-${d.key}`}
                            onClick={() => { setDeliverError(null); setDelivering(d); }}>{tm('delivery_deliver_action')}</button>
                        )}
                        <Link href={d.view_href} data-testid={`home-merchandise-view-${d.key}`}
                          style={{ ...secondaryBtnSmall, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>{t('action_view')}</Link>
                      </div>
                    </div>
                  );
                })}
              </Panel>
        );
      }
      case 'classes': return data.classes && (
              <Panel handle={handle} title={t('classes_title')} icon={<CalendarClockIcon size={18} />}
                footer={<Link href={`/${locale}/calendar`} className="gd-home-link" style={linkStyle}>{t('classes_view_all')}</Link>}>
                {data.classes.length === 0 ? (
                  <p style={{ ...mutedTextStyle, margin: 0 }}>{t('classes_empty')}</p>
                ) : data.classes.map((k) => {
                  const full = k.capacity != null && k.booked_count >= k.capacity;
                  return (
                    <div key={k.id} className="gd-home-row" style={row} data-testid={`home-class-${k.id}`}>
                      <div style={{ display: 'flex', gap: 12, minWidth: 0, flex: 1 }}>
                        <strong style={{ minWidth: 54, fontVariantNumeric: 'tabular-nums' }}>{formatGymTime(k.starts_at, fmt)}</strong>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600 }}>{k.name}{k.attendees.some((a) => a.is_guest) && <TrialGuestChip event />}</div>
                          <div style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)' }}>
                            {t('class_duration', { minutes: classMinutes(k) })}
                            {k.service_name ? ` · ${k.service_name}` : ''}
                          </div>
                          {(k.trainer_name || k.center_name || k.space_name) && (
                            <div style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                              {k.trainer_name && <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}><DumbbellIcon size={14} />{k.trainer_name}</span>}
                              {(k.center_name || k.space_name) && <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}><BuildingIcon size={14} />{[k.center_name, k.space_name].filter(Boolean).join(' · ')}</span>}
                            </div>
                          )}
                          {k.attendees.length > 0 && (
                            <div style={{ marginTop: 4, display: 'grid', gap: 4 }} data-testid={`home-class-attendees-list-${k.id}`}>
                              {k.attendees.map((a) => (
                                <div key={a.booking_id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  {a.image_url
                                    // eslint-disable-next-line @next/next/no-img-element
                                    ? <img src={a.image_url} alt="" width={24} height={24} style={{ borderRadius: '50%', objectFit: 'cover' }} />
                                    : <span aria-hidden style={{ width: 24, height: 24, borderRadius: '50%', background: 'var(--gd-border, #e5e7eb)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700 }}>{a.name.charAt(0).toUpperCase()}</span>}
                                  <div style={{ minWidth: 0 }}>
                                    <div style={{ fontSize: 13, lineHeight: 1.2 }}>{a.name}{a.is_guest && <TrialGuestChip />}</div>
                                    <TrialGuestRemarks remarks={a.remarks} />
                                    {!a.is_guest && <div style={{ fontSize: 10, color: 'var(--gd-text-muted, #6b7280)' }}>
                                      {a.last_attended ? t('class_last_attended', { date: formatGymDate(a.last_attended, fmt) }) : t('class_never_attended')}
                                    </div>}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                          <div style={{ fontSize: 12, marginTop: 2 }}>
                            <span style={{ fontWeight: 600, color: full ? 'var(--gd-warning, #d97706)' : 'inherit' }}>
                              {k.booked_count}{k.capacity != null ? `/${k.capacity}` : ''} {t('class_booked')}
                            </span>
                            {k.waitlist_count > 0 && <span style={{ color: 'var(--gd-warning, #d97706)' }}>{` · ${t('class_waitlist', { count: k.waitlist_count })}`}</span>}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {canStartClass(k.status) && (
                          <button type="button" style={primaryBtnSmall()} data-testid={`home-class-start-${k.id}`}
                            onClick={() => setAttendeesFor({ id: k.id, name: k.name, mode: 'celebrate', hasService: k.has_service })}>{t('class_start')}</button>
                        )}
                        <Link href={editClassHref(k.id, locale)} style={{ ...secondaryBtnSmall, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }} title={t('class_open_calendar')} aria-label={t('class_open_calendar')}
                          data-testid={`home-class-calendar-${k.id}`}><CalendarIcon size={16} /></Link>
                        <button type="button" style={{ ...secondaryBtnSmall, display: 'inline-flex', alignItems: 'center' }} title={t('class_attendees')} aria-label={t('class_attendees')}
                          data-testid={`home-class-attendees-${k.id}`} onClick={() => setAttendeesFor({ id: k.id, name: k.name, mode: 'view' })}><ListIcon size={16} /></button>
                        {canStartClass(k.status) && canWriteCalendar && (
                          <button type="button" style={{ ...secondaryBtnSmall, display: 'inline-flex', alignItems: 'center' }} title={t('class_cancel')} aria-label={t('class_cancel')}
                            data-testid={`home-class-cancel-${k.id}`} onClick={() => setCancelFor({ id: k.id, name: k.name, hasEnded: new Date(k.ends_at).getTime() < Date.now() })}><XCircleIcon size={16} /></button>
                        )}
                        {classMessagingOn && canStartClass(k.status) && (
                          <button type="button" style={secondaryBtnSmall} onClick={() => setMessageClass({ id: k.id, name: k.name })}>{tc('send_communication')}</button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </Panel>
      );
      case 'latest_members': return data.latest_members && (
              <Panel handle={handle} title={t('members_title')} icon={<ContactsIcon size={18} />}
                footer={<Link href={`/${locale}/members`} className="gd-home-link" style={linkStyle}>{t('members_view_all')}</Link>}>
                {data.latest_members.length === 0 ? (
                  <p style={{ ...mutedTextStyle, margin: 0 }}>{t('members_empty')}</p>
                ) : data.latest_members.map((m) => (
                  <div key={m.id} className="gd-home-row" style={{ ...row, justifyContent: 'flex-start' }}>
                    <Avatar name={m.name} src={m.image_url} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <Link href={memberHref(m.id, locale, 'profile')} style={{ color: 'inherit', fontWeight: 600 }}>{m.name}</Link>
                      <div style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)' }}>{m.plan_name ?? t('members_plan_none')}</div>
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)', whiteSpace: 'nowrap' }}>{formatGymDate(m.created_at, fmt)}</span>
                  </div>
                ))}
              </Panel>
      );
      default: return null;
    }
  };

  return (
    <div style={{ padding: 24 }}>
      <InlineStyle css={homeFocusCss} />
      <HomeHeader
        greeting={name ? t('greeting', { name }) : t('greeting_anonymous')}
        intro={t('intro')}
        sentence={sentence}
        imageUrl={data?.welcome_image_url ?? null}
      />

      {error && <p style={mutedTextStyle}>{t('error')}</p>}
      {!data && loading && <p style={mutedTextStyle}>{t('loading')}</p>}

      {data && (
        <>
          <div style={cardsGrid}>
            {c?.active_members && (
              <SummaryCard {...METRIC_ICONS.active_members} label={t('card_active_members')} value={String(c.active_members.count)}
                sub={t('card_active_members_sub', { count: c.active_members.joined_this_week })}
                href={`/${locale}/members?enrollment_status=active`} />
            )}
            {c?.new_members && (
              <SummaryCard {...METRIC_ICONS.new_members} label={t('card_new_members')} value={String(c.new_members.count)}
                sub={t('card_new_members_sub', { days: c.new_members.days })} hint={t('card_new_members_hint', { days: c.new_members.days })}
                onClick={() => setTrendsOpen(true)} />
            )}
            {c?.classes_today && (
              <SummaryCard {...METRIC_ICONS.classes} label={t('card_classes')} value={`${c.classes_today.count} / ${c.classes_today.total}`}
                sub={t('card_classes_sub', { count: c.classes_today.waitlist_total })} href={`/${locale}/calendar`} />
            )}
            {c?.outstanding_payments && (
              <SummaryCard {...METRIC_ICONS.payments} label={t('card_payments')} value={formatGymAmount(c.outstanding_payments.amount, fmt)}
                sub={t('card_payments_sub', { count: c.outstanding_payments.count, paid: c.outstanding_payments.paid_count })}
                href={taskHref('payments_with_issues', locale)} />
            )}
            {/* #4874: where Top Trainers was, under the same access. */}
            {data.access.members && <PlatformStatusCard />}
            {c?.attendance && (
              <SummaryCard {...METRIC_ICONS.average} label={t('card_avg_classes')}
                value={formatGymNumber(c.attendance.average_classes_per_member_per_week, fmt)}
                sub={t('card_avg_classes_sub', { weeks: c.attendance.weeks })} hint={t('card_avg_classes_hint', { weeks: c.attendance.weeks })} />
            )}
          </div>

          <div style={{ marginBottom: 24 }}>
            <Panel title={t('quick_title')} icon={<LightningIcon size={18} />} testId="home-quick-actions">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                {quickActions.map((qa) => quickLink(qa.key))}
                <button type="button" onClick={() => setNewReminder(true)} data-testid="home-quick-new_reminder"
                  style={{ ...primaryBtnSmall(), textAlign: 'center', display: 'block', width: '100%', boxSizing: 'border-box', padding: '10px 12px' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}><PlusIcon size={16} />{t('quick_new_reminder')}</span>
                </button>
                {quickLink('view_reminders')}
                {data.access.members && canMassMessage && (
                  <button type="button" onClick={() => setMassOpen(true)} data-testid="home-quick-mass_communication"
                    style={{ ...primaryBtnSmall(), textAlign: 'center', display: 'block', width: '100%', boxSizing: 'border-box', padding: '10px 12px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}><MegaphoneIcon size={16} />{t('quick_mass_communication')}</span>
                  </button>
                )}
              </div>
            </Panel>
          </div>

          <SortableItems ids={visibleCardIds} layout="grid" onReorder={reorderCards}>
            <div style={homeCardsGrid} data-testid="home-cards">
              {visibleCards.map((key) => (
                <SortableItem key={key} id={homeCardId(key)} enabled label={t('card_drag_handle')} style={{ display: 'flex', minWidth: 0 }}>
                  {(handle) => renderCard(key, handle)}
                </SortableItem>
              ))}
            </div>
          </SortableItems>
        </>
      )}
      <DeliverModal
        open={delivering !== null}
        productName={delivering?.product_name ?? ''}
        quantities={delivering}
        busy={deliveryBusy}
        error={deliverError}
        onCancel={() => { if (!deliveryBusy) setDelivering(null); }}
        onConfirm={(body) => { void submitDelivery(body); }}
      />
      {newReminder && (
        <ReminderFormModal reminder={null} onClose={() => setNewReminder(false)}
          onSaved={() => { setNewReminder(false); toast(trm('saved'), 'success'); load(); }} />
      )}
      {reminderDetails && <ReminderDetailsModal reminder={reminderDetails} onClose={() => setReminderDetails(null)} />}
      {massOpen && <MassCommunicationModal onClose={() => setMassOpen(false)} />}
      <MembershipTrendsModal open={trendsOpen} onClose={closeTrends} />
      {messageClass && (
        <ClassCommunicationModal sessionId={messageClass.id} sessionName={messageClass.name} onClose={() => setMessageClass(null)} />
      )}
      {attendeesFor && (
        <HomeClassAttendees sessionId={attendeesFor.id} sessionName={attendeesFor.name} mode={attendeesFor.mode} hasService={attendeesFor.hasService}
          onClose={() => setAttendeesFor(null)} onCompleted={load} onChanged={load} />
      )}
      {cancelFor && (
        <HomeClassCancel sessionId={cancelFor.id} sessionName={cancelFor.name} hasEnded={cancelFor.hasEnded}
          onClose={() => setCancelFor(null)} onCancelled={load} />
      )}
      {imageFor && (
        <PromotionImageModal name={imageFor.name} imageUrl={imageFor.image_url ?? imageFor.image_thumbnail_url}
          onClose={() => setImageFor(null)} closeLabel={tm('close')} noImageLabel={tm('image_none')} />
      )}
      <ConfirmDialog
        open={!!ignoreFor}
        tone="primary"
        title={t('ignore_welcome_title')}
        message={ignoreFor ? t('ignore_welcome_message', { name: ignoreFor.name }) : ''}
        confirmLabel={t('ignore_welcome_confirm')}
        cancelLabel={t('ignore_welcome_cancel')}
        busy={ignoring}
        onCancel={() => { if (!ignoring) setIgnoreFor(null); }}
        onConfirm={async () => {
          if (!ignoreFor || ignoring) return;
          const member = ignoreFor;
          setIgnoring(true);
          try {
            await apiFetch(`/members/${member.id}/welcomed`, { method: 'PUT', body: JSON.stringify({ welcomed: true }) });
            setData((d) => (d ? { ...d, tasks: withoutWelcomedMember(d.tasks, member.id) } : d));
            setIgnoreFor(null);
            load();
          } catch (err: any) {
            // The dialog stays open so Confirm is the retry; nothing is dismissed.
            toast(err?.message ?? t('ignore_welcome_error'));
          } finally {
            setIgnoring(false);
          }
        }}
      />
      {welcomeFor && welcomeDraft !== undefined && (
        <MemberCommunicationModal
          memberId={welcomeFor.id}
          memberName={welcomeFor.name}
          initial={welcomeDraft}
          onClose={() => setWelcomeFor(null)}
          onSent={async () => {
            // The task counts `welcomed_at IS NULL`, so a sent welcome stamps it
            // and the refetch drops this member (and only this member).
            try { await apiFetch(`/members/${welcomeFor.id}/welcomed`, { method: 'PUT', body: JSON.stringify({ welcomed: true }) }); } catch { /* task simply stays */ }
            load();
          }}
        />
      )}
    </div>
  );
}
