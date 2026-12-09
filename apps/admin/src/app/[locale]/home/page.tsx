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
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { formatGymAmount, formatGymDate, formatGymDateOnly, formatGymNumber, formatGymTime } from '@/lib/gymFormat';
import { primaryBtnSmall } from '@/components/ui';
import {
  Avatar, CountBadge, HomeHeader, HomeTone, METRIC_ICONS, Panel, SummaryCard, ToneIcon, cardsGrid, homeFocusCss, linkStyle, panelsGrid, rowStyle as row,
} from '@/components/home/HomeParts';
import { StatusBadge } from '@/components/StatusBadge';
import { mandatoryStatusKey, mandatoryStatusTone } from '../members/mandatoryProductsView';
import { InlineStyle } from '@/components/InlineStyle';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useToast } from '@/components/Toast';
import { secondaryBtnSmall, cardMutedTextStyle as mutedTextStyle } from '@/components/formChrome';
import { HomeClassAttendees, HomeClassCancel, type AttendeesMode } from '@/components/home/HomeClassAttendees';
import { CalendarClockIcon, CheckIcon, ListIcon, XCircleIcon, ClipboardCheckIcon, ContactsIcon, LightningIcon, MegaphoneIcon, UserPlusIcon, WalletIcon, ArrowRightIcon } from '@/components/home/HomeIcons';
import { CalendarIcon, CreditCardIcon, UsersIcon, DumbbellIcon, BuildingIcon } from '@/components/icons/NavIcons';
import { DeliverModal, useMerchandiseDelivery } from '@/components/merchandise/MerchandiseDelivery';
import { deliveredOverTotal, deliveryBadgeStatus, deliveryStatusLabelKey, isDeliveryStatus, merchandisePurchaseHref } from '@/lib/merchandiseDelivery';
import {
  HomeData, type HomeMerchandiseDelivery, TASK_ACTION_KEY, canStartClass, withoutWelcomedMember, editClassHref, memberHref, orderedTasks, pendingEventHref, quickActionHref, startClassHref, taskHref, taskSampleHref, taskSampleLabel,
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
  services_not_scheduled: <CalendarClockIcon size={16} />,
  prebookings_released: <CalendarClockIcon size={16} />,
  prebookings_without_balance: <CalendarClockIcon size={16} />,
  events_with_waitlist: <CalendarClockIcon size={16} />,
  payments_with_issues: <CreditCardIcon size={16} />,
};

const QUICK_ICON: Record<QuickActionKey, ReactNode> = {
  add_member: <UserPlusIcon size={16} />,
  manage_member: <UsersIcon size={16} />,
  new_class: <CalendarIcon size={16} />,
  review_payments: <CreditCardIcon size={16} />,
};

const TASK_TONE: Record<HomeTaskKey, HomeTone> = {
  events_without_space: 'classes',
  events_without_trainer: 'classes',
  welcome_new_members: 'growth',
  access_to_review: 'members',
  services_not_scheduled: 'members',
  prebookings_released: 'members',
  prebookings_without_balance: 'members',
  events_with_waitlist: 'classes',
  payments_with_issues: 'payments',
};

export default function HomePage() {
  const t = useTranslations('home');
  const tm = useTranslations('members');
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
  // #4206 stage 2 — Home → Merchandise's Deliver, the same modal and workflow as the member's `⋮`.
  const deliveryWrites = useMerchandiseDelivery();
  const [delivering, setDelivering] = useState<HomeMerchandiseDelivery | null>(null);
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [deliverError, setDeliverError] = useState<string | null>(null);
  const { user } = useUser();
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

  async function submitDelivery(body: object) {
    if (!delivering || deliveryBusy) return;
    setDeliveryBusy(true);
    const errKey = await deliveryWrites.deliver(delivering.member_id, delivering.purchase_id, body);
    setDeliveryBusy(false);
    if (errKey) { setDeliverError(errKey); if (errKey === 'delivery_error_changed') load(); return; }
    setDelivering(null);
    load();
  }

  const name = user?.firstName ?? user?.fullName ?? null;
  const tasks = data ? orderedTasks(data.tasks) : [];
  const c = data?.cards;
  const quickActions: { key: QuickActionKey }[] = [
    ...(data?.access.members && canWriteMembers ? [{ key: 'add_member' as const }] : []),
    ...(data?.access.members ? [{ key: 'manage_member' as const }] : []),
    ...(data?.access.classes && canWriteCalendar ? [{ key: 'new_class' as const }] : []),
    ...(data?.access.payments ? [{ key: 'review_payments' as const }] : []),
  ];

  const classMinutes = (k: { starts_at: string; ends_at: string }) =>
    Math.max(1, Math.round((new Date(k.ends_at).getTime() - new Date(k.starts_at).getTime()) / 60000));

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
                sub={t('card_new_members_sub')} hint={t('card_new_members_hint')} href={`/${locale}/members`} />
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
            {c?.attendance && (
              <>
                <SummaryCard {...METRIC_ICONS.trainers} label={t('card_top_trainers')} value={String(c.attendance.top_trainers)}
                  sub={t('card_top_trainers_sub', { weeks: c.attendance.weeks })} hint={t('card_top_trainers_hint', { weeks: c.attendance.weeks })} />
                <SummaryCard {...METRIC_ICONS.average} label={t('card_avg_classes')}
                  value={formatGymNumber(c.attendance.average_classes_per_member_per_week, fmt)}
                  sub={t('card_avg_classes_sub', { weeks: c.attendance.weeks })} hint={t('card_avg_classes_hint', { weeks: c.attendance.weeks })} />
              </>
            )}
          </div>

          <div style={{ marginBottom: 24 }}>
            <Panel title={t('quick_title')} icon={<LightningIcon size={18} />} testId="home-quick-actions">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                {quickActions.map((qa) => (
                  <Link key={qa.key} href={quickActionHref(qa.key, locale)} data-testid={`home-quick-${qa.key}`}
                    style={{ ...primaryBtnSmall(), textDecoration: 'none', textAlign: 'center', display: 'block', boxSizing: 'border-box', padding: '10px 12px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>{QUICK_ICON[qa.key]}{t(`quick_${qa.key}`)}</span>
                  </Link>
                ))}
                {data.access.members && canMassMessage && (
                  <button type="button" onClick={() => setMassOpen(true)} data-testid="home-quick-mass_communication"
                    style={{ ...primaryBtnSmall(), textAlign: 'center', display: 'block', width: '100%', boxSizing: 'border-box', padding: '10px 12px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}><MegaphoneIcon size={16} />{t('quick_mass_communication')}</span>
                  </button>
                )}
              </div>
            </Panel>
          </div>

          <div style={{ ...panelsGrid, marginBottom: 16 }}>
            <Panel title={t('tasks_title')} icon={<ClipboardCheckIcon size={18} />} ariaLabel={t('tasks_title')}
              aside={<span data-testid="home-task-count"><CountBadge count={tasks.length} tone={tasks.length ? 'payments' : 'growth'} /><span style={{ ...mutedTextStyle, marginLeft: 8 }}>{t('tasks_count', { count: tasks.length })}</span></span>}>
              {tasks.length === 0 ? (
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
            </Panel>

            {data.pending_payment_members && (
              <Panel title={t('pending_title')} icon={<WalletIcon size={18} />} testId="home-pending-payments"
                aside={<strong style={{ fontSize: 22 }} data-testid="home-pending-count">{data.pending_payment_members.count}</strong>}
                footer={data.pending_payment_members.count > data.pending_payment_members.members.length ? (
                  <Link href={taskHref('payments_with_issues', locale)} className="gd-home-link" style={linkStyle}>{t('pending_view_all', { count: data.pending_payment_members.count })}</Link>
                ) : undefined}>
                <p style={{ ...mutedTextStyle, margin: '0 0 8px' }}>{t('pending_sub', { count: data.pending_payment_members.count })}</p>
                {data.pending_payment_members.members.length === 0 ? (
                  <p style={{ ...mutedTextStyle, margin: '12px 0 0' }}>{t('pending_empty')}</p>
                ) : data.pending_payment_members.members.map((m) => (
                  <div key={m.member_id} className="gd-home-row" style={{ ...row, flexWrap: 'wrap' }} data-testid={`home-pending-${m.member_id}`}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <Link href={memberHref(m.member_id, locale, 'profile')} style={{ color: 'inherit', fontWeight: 600 }}>{m.name}</Link>
                      <div style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)' }}>{m.plan_name ?? t('members_plan_none')}</div>
                    </div>
                    <strong>{formatGymAmount(m.outstanding_amount, fmt)}</strong>
                    <StatusBadge status={m.payment_status} label={tm(`payment_status_${m.payment_status}`)} />
                    {/* #3569: each due, unresolved Billing Event, opening the member's Payments tab at it. */}
                    {(m.events ?? []).length > 0 && (
                      <div style={{ flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                        {m.events.map((e) => (
                          <Link key={e.billing_event_id} href={pendingEventHref(m.member_id, e.billing_event_id, locale)}
                            aria-label={t('pending_event_open', { id: e.billing_event_id })}
                            data-testid={`home-pending-event-${e.billing_event_id}`}
                            style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'inherit', textDecoration: 'none' }}>
                            <StatusBadge status={e.status} label={t(`mandatory_status_${e.status}`)} />
                            <span style={mutedTextStyle}>#{e.billing_event_id} · {t('pending_event_due', { date: formatGymDateOnly(e.billing_date, fmt) })}</span>
                            <span style={mutedTextStyle}>{t('pending_event_attempts', { count: e.attempt_count })}</span>
                            <span style={{ marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>{formatGymAmount(e.amount, fmt)}</span>
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </Panel>
            )}

            {data.unpaid_mandatory_products && (
              <Panel title={t('mandatory_title')} icon={<WalletIcon size={18} />} testId="home-unpaid-mandatory"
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
            )}
          </div>

          {data.merchandise_deliveries && (
            <div style={{ marginBottom: 16 }}>
              <Panel title={t('merchandise_title')} icon={<WalletIcon size={18} />} testId="home-merchandise"
                aside={<strong style={{ fontSize: 22 }} data-testid="home-merchandise-count">{data.merchandise_deliveries.length}</strong>}>
                <p style={{ ...mutedTextStyle, margin: '0 0 8px' }}>{t('merchandise_sub')}</p>
                {data.merchandise_deliveries.length === 0 ? (
                  <p style={{ ...mutedTextStyle, margin: '12px 0 0' }}>{t('merchandise_empty')}</p>
                ) : data.merchandise_deliveries.map((d) => {
                  const statusKey = deliveryStatusLabelKey(d.delivery_status);
                  return (
                    <div key={d.purchase_id} className="gd-home-row" style={{ ...row, flexWrap: 'wrap' }} data-testid={`home-merchandise-${d.purchase_id}`}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <Link href={memberHref(d.member_id, locale)} style={{ color: 'inherit', fontWeight: 600 }}>{d.member_name}</Link>
                        <div style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)' }}>
                          {d.product_name} · {t('merchandise_origin_purchase')}
                          {d.purchased_at ? ` · ${formatGymDate(d.purchased_at, fmt)}` : ''}
                        </div>
                      </div>
                      <strong style={{ fontVariantNumeric: 'tabular-nums' }} title={t('merchandise_quantity_title')}>{deliveredOverTotal(d)}</strong>
                      {statusKey && isDeliveryStatus(d.delivery_status) && (
                        <StatusBadge status={deliveryBadgeStatus(d.delivery_status)} label={tm(statusKey as any)} />
                      )}
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {canWriteMembers && (
                          <button type="button" style={primaryBtnSmall()} data-testid={`home-merchandise-deliver-${d.purchase_id}`}
                            onClick={() => { setDeliverError(null); setDelivering(d); }}>{tm('delivery_deliver_action')}</button>
                        )}
                        <Link href={merchandisePurchaseHref(d.member_id, d.purchase_id, locale)} data-testid={`home-merchandise-view-${d.purchase_id}`}
                          style={{ ...secondaryBtnSmall, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>{t('action_view')}</Link>
                      </div>
                    </div>
                  );
                })}
              </Panel>
            </div>
          )}

          <div style={panelsGrid}>
            {data.incomplete_classes && data.incomplete_classes.count > 0 && (
              <Panel title={t('incomplete_title')} icon={<CalendarClockIcon size={18} />}
                aside={<strong style={{ fontSize: 22 }} data-testid="home-incomplete-count">{data.incomplete_classes.count}</strong>}>
                <p style={{ ...mutedTextStyle, margin: '0 0 8px' }}>{t('incomplete_sub')}</p>
                {data.incomplete_classes.items.map((i) => (
                  <div key={`${i.event_id}-${i.service_id}`} className="gd-home-row" style={row} data-testid={`home-incomplete-${i.event_id}-${i.service_id}`}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600 }}>{i.event_name} · {i.service_name}</div>
                      <div style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)' }}>
                        {formatGymDate(i.starts_at, fmt)} {formatGymTime(i.starts_at, fmt)} · {i.participants.join(', ')}
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--gd-warning, #d97706)' }}>
                        {t('incomplete_occupancy', { occupied: i.occupied, capacity: i.capacity, remaining: i.remaining })}
                      </div>
                    </div>
                    <Link href={startClassHref(i.event_id, locale)} className="gd-home-link" style={linkStyle}>{t('incomplete_open')}</Link>
                  </div>
                ))}
              </Panel>
            )}
            {data.classes && (
              <Panel title={t('classes_title')} icon={<CalendarClockIcon size={18} />}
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
                          <div style={{ fontWeight: 600 }}>{k.name}</div>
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
                                <div key={a.member_id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  {a.image_url
                                    // eslint-disable-next-line @next/next/no-img-element
                                    ? <img src={a.image_url} alt="" width={24} height={24} style={{ borderRadius: '50%', objectFit: 'cover' }} />
                                    : <span aria-hidden style={{ width: 24, height: 24, borderRadius: '50%', background: 'var(--gd-border, #e5e7eb)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700 }}>{a.name.charAt(0).toUpperCase()}</span>}
                                  <div style={{ minWidth: 0 }}>
                                    <div style={{ fontSize: 13, lineHeight: 1.2 }}>{a.name}</div>
                                    <div style={{ fontSize: 10, color: 'var(--gd-text-muted, #6b7280)' }}>
                                      {a.last_attended ? t('class_last_attended', { date: formatGymDate(a.last_attended, fmt) }) : t('class_never_attended')}
                                    </div>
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
            )}
            {data.latest_members && (
              <Panel title={t('members_title')} icon={<ContactsIcon size={18} />}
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
            )}
          </div>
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
      {massOpen && <MassCommunicationModal onClose={() => setMassOpen(false)} />}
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
