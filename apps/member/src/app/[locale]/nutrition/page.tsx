'use client';

import { completionActions, itemsToMark, sectionLevel, type CompletionLevel } from '@/lib/nutritionCompletion';
import { dayIndicatorBackground } from '@/lib/nutritionDayIndicator';
import { useEffect, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApp } from '@/context/AppContext';
import { useApiClient } from '@/lib/apiClient';
import { useFeatureFlags, isFeatureEnabled } from '@/context/FeatureFlagsContext';
import { BlockExerciseCarousel } from '@/components/BlockExerciseCarousel';
import { NutritionFoodCarousel } from '@/components/NutritionFoodCarousel';
import { NutritionItemRow, nutritionItemGridStyle } from '@/components/NutritionItemRow';
import { MealThumbnail } from '@/components/MealThumbnail';
import { NutritionPlanHeader } from '@/components/NutritionPlanHeader';
import { ExpandableNotes } from '@/components/ExpandableNotes';
import type { MealImageFields } from '@/lib/mealThumbnail';
import { TrainingSummaryCards } from '@/components/TrainingSummaryCards';
import { TrainingStatusLegend, DAY_STATUS_COLOR } from '@/components/TrainingStatusLegend';
import { NUTRITION_DAY_STATUSES, type NutritionDayStatus } from '@/lib/trainingDayStatus';
import { ProgressCounts, dayCardLabel, deviceToday, mondayIndex, monthCardLabel, canShowNextWeek, shiftWeekWithin, swipeWeekDelta, weekDates, weekStart } from '@/lib/trainingWeek';
import { memberTheme, primaryButtonStyle, sectionCardStyle, statusPillStyle, statusTone } from '@/lib/memberChrome';
import {
  NutritionFoodItem,
  NutritionGoalItem,
  NutritionRestrictionItem,
  frequencyLabel,
  goalDetail,
  goalLabel,
  mealTitle,
} from '@/lib/nutritionFood';

// Weekday / date names are locale-driven, not a gym format setting (allowlisted in member-gym-format-allowlist).
function dayText(locale: string, ymd: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' }).format(new Date(`${ymd}T00:00:00Z`));
}

interface Meal extends MealImageFields { id: number; notes: string | null; items: NutritionFoodItem[]; meal_name: string }
interface NutritionDay { id: number; weekday: number; meals: Meal[] }
interface NutritionPlan {
  id: number;
  /** #4014 stage 3: name, description and Member Notes arrive localized (member's language → English → first stored). */
  name: string;
  description: string | null;
  // #3491: the plan header's text under the name; older API builds omit it.
  member_notes?: string | null;
  days: NutritionDay[];
  goals: NutritionGoalItem[];
  restrictions: NutritionRestrictionItem[];
  /** #4699: the one frequency every restriction of the plan shares; older API builds omit it. */
  restrictions_frequency?: string | null;
}

const ALL_DAYS_WEEKDAY = 7;

// #1580: the same shape /me/training-progress answers, plus the week's day statuses.
interface NutritionProgress {
  day: ProgressCounts; week: ProgressCounts; month: ProgressCounts;
  // #3489: `score` is the day's weighted completion (0..100), null when nothing applies or it is ahead.
  week_days: { date: string; status: NutritionDayStatus; score?: number | null }[];
  today?: string;
}
const EMPTY_COUNTS: ProgressCounts = { completed: 0, total: 0, percent: 0 };
const EMPTY_PROGRESS: NutritionProgress = { day: EMPTY_COUNTS, week: EMPTY_COUNTS, month: EMPTY_COUNTS, week_days: [] };

export default function NutritionPage() {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { isLinked, loading: appLoading, supportMode } = useApp();
  const { flags: featureFlags } = useFeatureFlags();

  const [plan, setPlan] = useState<NutritionPlan | null | undefined>(undefined);
  // #1957: the assignment in force on the selected date (a past or later day may belong to another one).
  const [dayPlan, setDayPlan] = useState<NutritionPlan | null | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // #1580: the selected day is a date; the gym's today replaces the device clock once the API answers.
  const [today, setToday] = useState<string>(deviceToday());
  const [selectedDate, setSelectedDate] = useState<string>(deviceToday());
  const [progress, setProgress] = useState<NutritionProgress>(EMPTY_PROGRESS);
  // #3331: the date `progress` was read for, so a stale answer is never shown as the selected day's.
  const [progressDate, setProgressDate] = useState<string | null>(null);
  // The summary cards are always today's day, week and month, whichever week the calendar shows.
  const [summary, setSummary] = useState<NutritionProgress>(EMPTY_PROGRESS);
  // #3489: meal completions, keyed `mealId|date` -> level (Fully / Partially Done).
  const [mealLevels, setMealLevels] = useState<Record<string, 'partial' | 'done'>>({});
  // #1603: goal / dietary-restriction completions, keyed `goal|id|date` / `restriction|id|date` -> level.
  const [reqLevels, setReqLevels] = useState<Record<string, 'partial' | 'done'>>({});
  const [pendingReq, setPendingReq] = useState<string | null>(null);
  const [pendingRestrictions, setPendingRestrictions] = useState(false);
  const [pendingMeal, setPendingMeal] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [legendOpen, setLegendOpen] = useState(false);
  const [touchStart, setTouchStart] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (appLoading) return;
    if (!isLinked) { router.replace(`/${locale}`); return; }
    if (!supportMode && !isFeatureEnabled(featureFlags, 'member_web.my_nutrition')) { router.replace(`/${locale}`); return; }
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<{ plan: NutritionPlan | null }>('/me/nutrition-plan');
        if (!cancelled) setPlan(data.plan);
        if (data.plan) {
          const logs = await apiFetch<{ meal_id: number; logged_date: string; level?: 'partial' | 'done' }[]>('/me/nutrition-logs');
          if (!cancelled) setMealLevels(Object.fromEntries(logs.map((l) => [`${l.meal_id}|${String(l.logged_date).slice(0, 10)}`, l.level ?? 'done'])));
          const reqLogs = await apiFetch<{ goal_id: number | null; restriction_id: number | null; level: 'partial' | 'done'; logged_date: string }[]>('/me/nutrition-requirement-logs');
          if (!cancelled) {
            setReqLevels(Object.fromEntries(reqLogs.map((l) => [
              `${l.goal_id != null ? 'goal' : 'restriction'}|${l.goal_id ?? l.restriction_id}|${String(l.logged_date).slice(0, 10)}`, l.level])));
          }
        }
      } catch (err: any) {
        if (!cancelled) setError(err.message ?? t('nutrition.error'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [appLoading, isLinked, locale, supportMode, featureFlags]);

  useEffect(() => {
    if (!plan) return;
    if (selectedDate === today) { setDayPlan(plan); return; }
    let cancelled = false;
    apiFetch<{ plan: NutritionPlan | null }>(`/me/nutrition-plan?date=${selectedDate}`)
      .then((d) => { if (!cancelled) setDayPlan(d.plan); })
      .catch(() => { /* keep the previous day's plan on screen */ });
    return () => { cancelled = true; };
  }, [plan, selectedDate, today]);

  async function loadProgress(date: string) {
    try {
      const p = await apiFetch<NutritionProgress>(`/me/nutrition-progress?date=${date}`);
      setProgress(p);
      setProgressDate(date);
      const anchor = p.today ?? today;
      if (p.today && p.today !== today) {
        // #3331: a functional update, so a day picked while this request was in
        // flight is never reset to today by a stale closure.
        const gymToday = p.today;
        setSelectedDate((s) => (s === today ? gymToday : s));
        setToday(p.today);
      }
      if (date === anchor) setSummary(p);
      else setSummary(await apiFetch<NutritionProgress>(`/me/nutrition-progress?date=${anchor}`));
    } catch { /* progress is decoration; the meals still render */ }
  }

  useEffect(() => {
    if (appLoading || !isLinked || !plan) return;
    loadProgress(selectedDate);
  }, [appLoading, isLinked, plan, selectedDate, mealLevels]);

  function onTouchEnd(e: React.TouchEvent) {
    if (!touchStart) return;
    const t0 = e.changedTouches[0];
    const delta = swipeWeekDelta(t0.clientX - touchStart.x, t0.clientY - touchStart.y);
    setTouchStart(null);
    if (delta !== 0) setSelectedDate((d) => shiftWeekWithin(d, delta, today));
  }

  // The server enforces the future-date rule; the button is only hidden for it.
  // #3489: it also only ever raises a meal's level (partial -> done), so the stored level is shown.
  async function markMeal(meal: Meal, level: 'partial' | 'done') {
    setPendingMeal(meal.id);
    setMessage(null);
    try {
      const row = await apiFetch<{ level?: 'partial' | 'done' }>('/me/nutrition-logs', { method: 'POST', body: JSON.stringify({ meal_id: meal.id, logged_date: selectedDate, level }) });
      setMealLevels((prev) => ({ ...prev, [`${meal.id}|${selectedDate}`]: row?.level ?? level }));
    } catch (err: any) { setMessage(err.message ?? t('nutrition.error')); }
    finally { setPendingMeal(null); }
  }

  // #1603: the server decides eligibility and only ever raises partial -> done.
  function logRequirement(kind: 'goal' | 'restriction', id: number, level: 'partial' | 'done') {
    const body = { [kind === 'goal' ? 'goal_id' : 'restriction_id']: id, logged_date: selectedDate, level };
    return apiFetch<{ level: 'partial' | 'done' }>('/me/nutrition-requirement-logs', { method: 'POST', body: JSON.stringify(body) });
  }

  async function markGoal(id: number) {
    const key = `goal|${id}|${selectedDate}`;
    setPendingReq(key);
    setMessage(null);
    try {
      const row = await logRequirement('goal', id, 'done');
      setReqLevels((prev) => ({ ...prev, [key]: row.level }));
      loadProgress(selectedDate);
    } catch (err: any) { setMessage(err.message ?? t('nutrition.error')); }
    finally { setPendingReq(null); }
  }

  const restrictionLevel = (id: number): CompletionLevel => reqLevels[`restriction|${id}|${selectedDate}`];

  // #4702: the restrictions are completed together, like a meal's foods, but each keeps its own
  // log — what the progress counts. Every answer that arrived is kept even if another one failed.
  async function markRestrictions(items: NutritionRestrictionItem[], level: 'partial' | 'done') {
    const targets = itemsToMark(items, restrictionLevel, level);
    setPendingRestrictions(true);
    setMessage(null);
    const results = await Promise.allSettled(targets.map((r) => logRequirement('restriction', r.id, level)));
    const saved: Record<string, 'partial' | 'done'> = {};
    results.forEach((res, i) => {
      if (res.status === 'fulfilled') saved[`restriction|${targets[i].id}|${selectedDate}`] = res.value.level;
    });
    setReqLevels((prev) => ({ ...prev, ...saved }));
    const failed = results.find((res): res is PromiseRejectedResult => res.status === 'rejected');
    if (failed) setMessage(failed.reason?.message ?? t('nutrition.error'));
    setPendingRestrictions(false);
    loadProgress(selectedDate);
  }

  function levelPill(level: CompletionLevel) {
    if (level === 'done') return <span style={{ ...statusPillStyle(statusTone('completed')), fontSize: 11, padding: '2px 8px' }}>✓ {t('nutrition.meal_done')}</span>;
    if (level === 'partial') return <span style={{ ...statusPillStyle(statusTone('scheduled')), fontSize: 11, padding: '2px 8px' }}>{t('nutrition.partially_done_state')}</span>;
    return null;
  }

  function goalActions(id: number) {
    const level = reqLevels[`goal|${id}|${selectedDate}`];
    if (level === 'done') return levelPill(level);
    if (!completionActions('goal', level, selectedDate, today).showMarkDone) return null;
    return (
      <button type="button" onClick={() => markGoal(id)} disabled={pendingReq === `goal|${id}|${selectedDate}`} style={styles.cardBtn}>{t('nutrition.mark_done')}</button>
    );
  }

  // The state and the two completion actions of a header: a meal's and, since #4702, the
  // Dietary Restrictions section's, so the two cannot drift apart. #3546: one group that stays
  // beside the name while it fits and otherwise wraps onto a row of its own, aligned right.
  function headerActions(kind: 'meal' | 'restriction', name: string, level: CompletionLevel, busy: boolean, onMark: (level: 'partial' | 'done') => void) {
    const actions = completionActions(kind, level, selectedDate, today);
    if (!level && !actions.showMarkDone) return null;
    return (
      <div style={styles.mealActions}>
        {levelPill(level)}
        {/* #3489: Fully Done (the full credit) beside Partially Done (half of it). */}
        {actions.showMarkDone && (
          <button type="button" onClick={() => onMark('done')} disabled={busy}
                  aria-label={t('nutrition.fully_done_aria', { name })} style={styles.reqBtn}>
            {t('nutrition.fully_done')}
          </button>
        )}
        {actions.showPartiallyDone && (
          <button type="button" onClick={() => onMark('partial')} disabled={busy}
                  aria-label={t('nutrition.partially_done_aria', { name })} style={styles.reqBtn}>
            {t('nutrition.partially_done')}
          </button>
        )}
      </div>
    );
  }

  if (loading) {
    return <main style={styles.container}><p style={styles.hint}>{t('nutrition.loading')}</p></main>;
  }

  if (error) {
    return <main style={styles.container}><p style={{ ...styles.hint, color: memberTheme.statusError }}>{error}</p></main>;
  }

  // Defaulted rather than read straight off the payload: the Member app and the
  // API deploy from two workflows, so a member app running briefly ahead of the
  // API must render the page rather than throw on a missing key.
  const shown = dayPlan === undefined ? plan : dayPlan;
  const goals = shown?.goals ?? [];
  const restrictions = shown?.restrictions ?? [];
  const restrictionsFrequency = frequencyLabel(t, shown?.restrictions_frequency);
  const restrictionsLevel = sectionLevel(restrictions.map((r) => restrictionLevel(r.id)));

  // The plan's day numbering is Monday-based (0=Mon … 6=Sun), unlike training's.
  // #1874: another week shows its own dates and results.
  const otherWeek = weekStart(selectedDate) !== weekStart(today);
  const ddmm = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;
  // #3331: the day card follows the selected date — *Today* for today, its
  // DD/MM date for any other day, with that day's own figures.
  const dayKind = dayCardLabel(selectedDate, today);
  const dayLabel = dayKind === 'today' ? t('nutrition.progress_day') : ddmm(selectedDate);
  const weekLabel = otherWeek ? t('nutrition.progress_week_of', { date: ddmm(weekStart(selectedDate)) }) : t('nutrition.progress_week');
  // `progress` is the selected date's read; only show it once it answers for that date.
  // Another week keeps its pre-#3331 reading of `progress` untouched.
  const dayCounts = dayKind === 'today' ? summary.day
    : dayKind === 'weekday' ? (progressDate === selectedDate ? progress.day : EMPTY_COUNTS)
    : progress.day;
  const weekCounts = otherWeek ? progress.week : summary.week;
  // #3331: the month card names the selected date's month — *This Month (MM/YYYY)*
  // for today's month, *MM/YYYY* for another — and reports that month's figures.
  const month = monthCardLabel(selectedDate, today);
  const monthLabel = month.current ? t('nutrition.progress_this_month', { month: month.mmyyyy }) : month.mmyyyy;
  const monthCounts = month.current ? summary.month
    : (progressDate === selectedDate ? progress.month : EMPTY_COUNTS);
  const selectedWeekday = mondayIndex(selectedDate);
  const mealsForDate: Meal[] = (shown?.days ?? [])
    .filter((d) => d.weekday === ALL_DAYS_WEEKDAY || d.weekday === selectedWeekday)
    .flatMap((d) => d.meals);

  return (
    <main style={styles.container} onTouchStart={(e) => setTouchStart({ x: e.touches[0].clientX, y: e.touches[0].clientY })} onTouchEnd={onTouchEnd}>

      {message && <p style={{ ...styles.hint, color: memberTheme.statusError, margin: '0 0 12px' }}>{message}</p>}

      {!plan ? (
        <div style={styles.emptyCard}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>🥗</div>
          <p style={styles.hint}>{t('nutrition.empty')}</p>
        </div>
      ) : (
        <>
          <TrainingSummaryCards cards={[
            { label: dayLabel, percent: dayCounts.percent, detail: `${dayCounts.completed}/${dayCounts.total}` },
            { label: weekLabel, percent: weekCounts.percent, detail: `${weekCounts.completed}/${weekCounts.total}` },
            { label: monthLabel, percent: monthCounts.percent, detail: `${monthCounts.completed}/${monthCounts.total}` },
          ]} />

          <div style={styles.weekCard}>
            <div style={styles.weekNav}>
            <button type="button" onClick={() => setSelectedDate((d) => shiftWeekWithin(d, -1, today))}
                    aria-label={t('nutrition.week_prev')} title={t('nutrition.week_prev')} style={styles.weekArrow}>‹</button>
            <div style={{ ...styles.weekdayBar, flex: 1, minWidth: 0 }} role="group" aria-label={t('nutrition.week_nav_hint')}>
              {weekDates(selectedDate).map((date) => {
                const selected = date === selectedDate;
                const isTodayCell = date === today;
                const weekDay = progress.week_days.find((d) => d.date === date);
                const status: NutritionDayStatus = weekDay?.status ?? 'rest';
                const statusText = t(`nutrition.status_${status}` as any);
                const longDate = dayText(locale, date, { weekday: 'long', day: 'numeric', month: 'long' });
                return (
                  <div key={date} style={styles.dayCell}>
                    <button type="button" onClick={() => setSelectedDate(date)}
                            aria-pressed={selected} aria-current={isTodayCell ? 'date' : undefined}
                            aria-label={longDate} title={isTodayCell ? t('nutrition.today_marker') : undefined}
                            style={{ ...styles.dayBtn, ...(isTodayCell && !selected ? styles.dayBtnToday : {}), ...(selected ? styles.dayBtnActive : {}) }}>
                      <span style={styles.dayName}>{dayText(locale, date, { weekday: 'short' })}</span>
                      <span style={styles.dayNum}>{Number(date.slice(8, 10))}</span>
                    </button>
                    <button type="button" onClick={() => setLegendOpen(true)}
                            aria-label={`${longDate}: ${statusText}. ${t('nutrition.status_legend_open')}`}
                            title={statusText} style={styles.statusBtn}>
                      <span aria-hidden="true" style={{ ...styles.statusDot, background: dayIndicatorBackground(status, weekDay?.score, INDICATOR_COLORS) }} />
                      <span style={styles.srOnly}>{statusText}</span>
                    </button>
                  </div>
                );
              })}
            </div>
            <button type="button" onClick={() => setSelectedDate((d) => shiftWeekWithin(d, 1, today))}
                    disabled={!canShowNextWeek(selectedDate, today)}
                    aria-label={t('nutrition.week_next')} title={t('nutrition.week_next')}
                    style={{ ...styles.weekArrow, ...(!canShowNextWeek(selectedDate, today) ? { opacity: 0.35, cursor: 'default' } : {}) }}>›</button>
            </div>
          </div>

          {legendOpen && (
            <TrainingStatusLegend title={t('nutrition.status_legend_title')} closeLabel={t('nutrition.status_legend_close')}
              items={NUTRITION_DAY_STATUSES.map((st) => ({ status: st, label: t(`nutrition.status_legend_${st}` as any) }))}
              onClose={() => setLegendOpen(false)} />
          )}

          {/* #3491: the Assigned Nutrition Plan in force on the selected date — its
              name and Member Notes, once, above the day's meals. */}
          {shown && (
            <NutritionPlanHeader name={shown.name} notes={shown.member_notes}
              expandLabel={t('nutrition.plan_notes_expand')} collapseLabel={t('nutrition.plan_notes_collapse')} />
          )}

          {/* #1580: the selected date's meals — a day with its own weekday plus the "every day" ones. */}
          <section style={styles.section}>
            {/* #3491: the selected date is the day selector's; this section is titled MEALS. */}
            <h2 style={styles.h2}>{t('nutrition.meals_title')}</h2>
            {mealsForDate.length === 0 ? (
              <p style={styles.hint}>{t('nutrition.no_meals_today')}</p>
            ) : (
              <div style={styles.mealList}>
                {mealsForDate.map((meal) => {
                  const level = mealLevels[`${meal.id}|${selectedDate}`];
                  // #3841: the meal's title is its Base Meal's name, localized by the API — nothing else.
                  const title = mealTitle(meal);
                  return (
                    // #3428: a meal is a section of its own — its header sits on
                    // the page background, outside the grey card, exactly as the
                    // page's other headings do, and only its foods sit in the card.
                    <div key={meal.id} style={styles.mealBlock}>
                      <div style={styles.mealHead}>
                        {/* #3404: the meal's Base Meal picture, a fixed circle left of its name. */}
                        <MealThumbnail meal={meal} title={title} />
                        {/* #3564: the meal's own notes sit right under its name, on the
                            page background and outside the foods' card, clamped to two
                            lines; tapping the text expands and collapses it. */}
                        <div style={styles.mealTitleCol}>
                          <h3 style={styles.mealName}>
                            {title}
                          </h3>
                          <ExpandableNotes notes={meal.notes} style={styles.mealNotes}
                            expandLabel={t('nutrition.plan_notes_expand')} collapseLabel={t('nutrition.plan_notes_collapse')} />
                        </div>
                        {/* #1580: completion belongs to the whole meal, so its actions sit in the meal's own header. */}
                        {headerActions('meal', title, level, pendingMeal === meal.id, (l) => markMeal(meal, l))}
                      </div>
                      {meal.items.length > 0 && (
                      <div style={styles.mealCard}>
                        {/* #722: the meal's foods are swipeable image cards, one
                            carousel per meal — the items of a meal are the
                            alternatives the member chooses between. */}
                        <NutritionFoodCarousel items={meal.items} label={title} />
                      </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          {/* #932 §2 — the goal's name is a slug (`weight_loss`), translated
              before it is shown, and its value and frequency read as
              "1 l · Every day". Both sections render through the same row, so they
              cannot drift apart (§4), and each says so in words when it is
              empty rather than disappearing (§5). */}
          <section style={styles.section}>
            <h2 style={styles.h2}>{t('nutrition.goals')}</h2>
            <div style={styles.card}>
              {goals.length === 0 ? (
                <p style={styles.sectionEmpty}>{t('nutrition.goals_empty')}</p>
              ) : (
                <div style={nutritionItemGridStyle}>{goals.map((g) => (
                  <NutritionItemRow
                    key={g.id}
                    name={goalLabel(t, g.item_name)}
                    detail={goalDetail(t, g)}
                    imageUrl={g.image_url ?? null}
                    actions={goalActions(g.id)}
                  />
                ))}</div>
              )}
            </div>
          </section>

          {/* #4702: laid out like a meal — the header (name, the one frequency they share, the
              completion actions) on the page background, the restrictions in a carousel below. */}
          <section style={styles.section}>
            <div style={styles.restrictionsHead}>
              <div style={styles.mealTitleCol}>
                <h2 style={{ ...styles.h2, margin: 0 }}>{t('nutrition.restrictions')}</h2>
                {restrictions.length > 0 && restrictionsFrequency && <p style={styles.sectionFrequency}>{restrictionsFrequency}</p>}
              </div>
              {restrictions.length > 0 && headerActions('restriction', t('nutrition.restrictions'), restrictionsLevel, pendingRestrictions, (l) => markRestrictions(restrictions, l))}
            </div>
            {restrictions.length === 0 ? (
              <div style={styles.card}><p style={styles.sectionEmpty}>{t('nutrition.restrictions_empty')}</p></div>
            ) : (
              <div style={styles.mealCard}>
                <BlockExerciseCarousel
                  groupLabel={t('nutrition.restrictions')}
                  prevLabel={t('nutrition.previous_food')}
                  nextLabel={t('nutrition.next_food')}
                  positionLabel={(current, total) => t('nutrition.carousel_position', { current, total })}
                  cards={restrictions.map((r) => {
                    // A restriction shows its own state only where it differs from the section's
                    // (they were completed one by one before #4702).
                    const own = restrictionLevel(r.id);
                    return (
                      <NutritionItemRow key={r.id} name={r.item_name} imageUrl={r.image_url} crossed
                        actions={own !== restrictionsLevel ? levelPill(own) : null} />
                    );
                  })}
                />
              </div>
            )}
          </section>

        </>
      )}
    </main>
  );
}

const INDICATOR_COLORS = { success: memberTheme.statusSuccess, error: memberTheme.statusError, status: DAY_STATUS_COLOR };

const styles: Record<string, React.CSSProperties> = {
  container:  { padding: 16, maxWidth: 720, margin: '0 auto' },
  title:      { margin: '8px 0 16px', fontSize: 24, fontWeight: 700, color: memberTheme.title1, fontFamily: memberTheme.title1Font },
  section:    { marginBottom: 20 },
  h2:         { margin: '0 0 10px', fontSize: 13, fontWeight: 700, color: memberTheme.title2, fontFamily: memberTheme.title2Font, textTransform: 'uppercase', letterSpacing: '0.05em' },
  card:       { ...sectionCardStyle, padding: '4px 18px' },
  mealList:   { display: 'flex', flexDirection: 'column', gap: 28 },
  mealBlock:  { display: 'flex', flexDirection: 'column', gap: 14 },
  mealHead:   { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 14 },
  // #3546: the name's 9rem basis is what makes this group wrap under it on a phone;
  // `marginLeft: auto` keeps the group right-aligned on either row.
  mealActions: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginLeft: 'auto' },
  restrictionsHead: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 14, marginBottom: 14 },
  mealCard:   { ...sectionCardStyle, padding: '14px 18px' },
  reqBtn:     { ...primaryButtonStyle, padding: '6px 12px', borderRadius: 8, fontSize: 13, fontWeight: 600 },
  cardBtn:    { ...primaryButtonStyle, display: 'block', boxSizing: 'border-box', maxWidth: '100%', width: '100%', margin: 0, padding: '10px 14px', borderRadius: 8, fontSize: 14, fontWeight: 600 },
  markDoneBtn: { ...primaryButtonStyle, display: 'block', width: '100%', margin: '10px 0 0', padding: '10px 14px', borderRadius: 8, fontSize: 14, fontWeight: 600 },
  weekCard:   { ...sectionCardStyle, padding: 10, marginBottom: 20 },
  weekNav:    { display: 'flex', alignItems: 'flex-start', gap: 4 },
  weekArrow:  { background: 'none', border: 'none', color: memberTheme.text, fontSize: 24, lineHeight: 1, padding: '6px 8px', minWidth: 36, minHeight: 36, cursor: 'pointer' },
  weekdayBar: { display: 'flex', justifyContent: 'space-between', gap: 4 },
  dayCell:    { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, position: 'relative' },
  dayBtn:     { width: '100%', maxWidth: 48, borderRadius: 10, padding: '6px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, background: memberTheme.contentSurface, color: memberTheme.textMuted, border: `1px solid ${memberTheme.separator}`, fontSize: 14, fontWeight: 600, cursor: 'pointer' },
  dayBtnToday: { borderColor: memberTheme.primaryButton, color: memberTheme.text },
  dayBtnActive: { background: memberTheme.primaryButton, color: memberTheme.primaryButtonText, borderColor: memberTheme.primaryButton },
  dayName:    { fontSize: 11, fontWeight: 600, textTransform: 'capitalize' },
  dayNum:     { fontSize: 16, fontWeight: 700 },
  statusBtn:  { background: 'none', border: 'none', padding: 6, cursor: 'pointer', display: 'flex' },
  statusDot:  { width: 12, height: 12, borderRadius: '50%', display: 'block' },
  srOnly:     { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' },
  mealTitleCol: { flex: '1 1 9rem', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 },
  mealName:   { margin: 0, minWidth: 0, fontSize: 22, fontWeight: 700, lineHeight: 1.2, color: memberTheme.title2, fontFamily: memberTheme.title2Font, overflowWrap: 'anywhere' },
  mealNotes:  { fontSize: 13, lineHeight: 1.45, color: memberTheme.textMuted, fontStyle: 'italic' },
  sectionFrequency: { color: memberTheme.textMuted, fontSize: 13, margin: 0 },
  sectionEmpty: { color: memberTheme.textMuted, fontSize: 13, margin: '14px 0' },
  emptyCard:  { ...sectionCardStyle, padding: '40px 24px', textAlign: 'center' },
  hint:       { color: memberTheme.textMuted, fontSize: 14, textAlign: 'center', margin: '20px 0' },
};
