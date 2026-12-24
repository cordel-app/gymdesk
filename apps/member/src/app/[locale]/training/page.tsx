'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApp } from '@/context/AppContext';
import { useApiClient } from '@/lib/apiClient';
import { useFeatureFlags, isFeatureEnabled } from '@/context/FeatureFlagsContext';
import { MemberProgress } from '@/components/MemberProgress';
import { ExerciseCardSummary } from '@/components/ExerciseCardSummary';
import { TrainingSummaryCards } from '@/components/TrainingSummaryCards';
import { TrainingStatusLegend, DAY_STATUS_COLOR } from '@/components/TrainingStatusLegend';
import { ExerciseEntryInput } from '@/components/ExerciseEntryInput';
import {
  ENTRY_FIELDS, SERIES_MAX, emptyEntry, entrySet, entryValues, seriesValid, setsIn, type EntryDraft, type LoggedEntry,
} from '@/lib/exerciseLogEntry';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { BlockExerciseCarousel } from '@/components/BlockExerciseCarousel';
import { StandaloneExercises } from '@/components/StandaloneExercises';
import { WorkoutThumbnail } from '@/components/WorkoutThumbnail';
import { ExpandableNotes } from '@/components/ExpandableNotes';
import { TrainingDateFromLink } from '@/components/TrainingDateFromLink';
import { groupWorkoutsByPlan, workoutBlockCounter, workoutNotes } from '@/lib/trainingWorkoutHeading';
import { ExerciseDetailsDialog } from '@/components/ExerciseDetailsDialog';
import { ExerciseVideoViewer } from '@/components/ExerciseMediaViewer';
import { exerciseVideoPosterUrl } from '@/lib/exerciseMedia';
import { DAY_STATUSES, blockCredits, blockLevelOn, dayCompletion, dayStatus, dayStatusKey, withBlockLevel, type BlockLevel, type DayBlockLog } from '@/lib/trainingDayStatus';
import { dayIndicatorBackground } from '@/lib/nutritionDayIndicator';
import { plansOnDate } from '@/lib/trainingPlanDates';
import { MY_TRAINING_TAB_FLAGS, TRAINING_TABS, resolveFlaggedTab, visibleFlaggedTabs, type TrainingTab } from '@/lib/memberWebTabs';
import {
  EMPTY_PROGRESS, TrainingProgress, deviceToday, mondayIndex, monthCardLabel, stepWeek, swipeWeekDelta, weekDates, weekStart,
} from '@/lib/trainingWeek';
import { EMPTY_NUMBERED, otherAssignedDates, joinedList, withoutUnselected, workoutNameById, type NumberedWeek } from '@/lib/numberedWorkouts';
import { NumberedWorkoutSelect } from '@/components/NumberedWorkoutSelect';
import { resultUnitKey, resultValueForPayload } from '@/lib/blockResult';
import {
  inputStyle,
  memberTheme,
  noticeStyle,
  primaryButtonStyle,
  secondaryButtonStyle,
  sectionCardStyle,
  statusPillStyle,
  statusTone,
} from '@/lib/memberChrome';

interface BlockExercise {
  id: number; position: number; exercise_id: number; exercise_name: string;
  min_reps: number | null; max_reps: number | null; sets: number | null; rest_seconds: number | null; tempo: string | null;
  // #723: the exercise's own media, already carried by the plan tree (#720) —
  // no request per exercise. #719 turned `exercise_image_thumbnail_url` on, and
  // part 2 `exercise_video_thumbnail_url` — the poster of an uploaded MP4.
  exercise_image_url?: string | null;
  exercise_image_thumbnail_url?: string | null;
  exercise_video_url?: string | null;
  exercise_video_thumbnail_url?: string | null;
  /** #1527: the exercise's full Description, localized by the API. */
  exercise_description?: string | null;
  exercise_short_description?: string | null;
  exercise_muscles?: string[] | null;
  exercise_primary_muscles?: string[] | null;
  exercise_category?: string | null;
  exercise_equipment?: string | null;
}

// #1009: a block carries no `result_type`. Migration 074 (#154) moved the result
// type down to the exercise instance, and `PLAN_TREE_SELECT` stopped sending it
// then — so `block.result_type` was `undefined` here, `undefined !== 'None'`
// passed, and `undefined.toLowerCase()` threw while rendering any block. The
// block's result is one optional free-text value; typed, per-set results are the
// exercise's, logged through `/me/exercise-logs` below.
interface Block {
  id: number; position: number; name: string | null; type: string;
  rounds: number | null; duration_seconds: number | null; work_seconds: number | null; rest_seconds: number | null;
  is_optional: boolean; notes: string | null;
  /** #1232: what the block's global result is counted in; null = the block records none. */
  result_unit?: string | null;
  exercises: BlockExercise[] | null;
}

interface Workout {
  id: number; position: number; name: string; description: string | null; scheduled_weekday: number | null;
  /** #4719: 1 … 7 for *Day N*, listed only on the days the member selected it. */
  numbered_day?: number | null;
  blocks: Block[] | null;
}

interface TrainingPlan {
  /** #4011 stage 4: name, description and Member Notes arrive localized (member's language → English → first stored). */
  id: number; name: string; description: string | null; member_notes?: string | null;
  start_date?: string | null; end_date?: string | null;
  workouts: Workout[] | null;
}

interface ExerciseLog {
  id: number; logged_date: string;
  sets: (LoggedEntry & { id: number })[] | null;
}

/** #1297: how many existing logs the inline table shows under the entry row. */
const INLINE_LOG_LIMIT = 5;


/** A calendar date's weekday (and day), in the app's language. */
function dayText(locale: string, date: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}

export default function TrainingPage() {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { isLinked, loading: appLoading, supportMode } = useApp();
  const { flags: featureFlags } = useFeatureFlags();

  const [plans, setPlans] = useState<TrainingPlan[]>([]);
  const [loading, setLoading] = useState(true);
  // #1370 stage 2: the selected day is a date; the gym's today replaces the device clock once the API answers.
  const [today, setToday] = useState<string>(deviceToday());
  const [selectedDate, setSelectedDate] = useState<string>(deviceToday());
  // #4431: a link's `?date=` chose the day, so the gym's today must not move it.
  // The reader remounts when the loading screen gives way to the page, so a date
  // already applied is not applied again over a day the member picked since.
  const dateFromLink = useRef<string | null>(null);
  function selectLinkedDate(date: string) {
    if (dateFromLink.current === date) return;
    dateFromLink.current = date;
    setSelectedDate(date);
  }
  const linkedDateReader = (
    <Suspense fallback={null}><TrainingDateFromLink onDate={selectLinkedDate} /></Suspense>
  );
  const [progress, setProgress] = useState<TrainingProgress>(EMPTY_PROGRESS);
  // #1879: the day and week cards follow the selected date; #3401: so does the month card,
  // reading today's month from `summary`.
  const [summary, setSummary] = useState<TrainingProgress>(EMPTY_PROGRESS);
  // #4719: the numbered workouts of the selected date's week, tagged with the date they answer for.
  const [numberedFor, setNumberedFor] = useState<{ date: string; week: NumberedWeek }>({ date: '', week: EMPTY_NUMBERED });
  const requestedDate = useRef('');
  const [selecting, setSelecting] = useState(false);
  const [touchStart, setTouchStart] = useState<{ x: number; y: number } | null>(null);
  const selectedWeekday = mondayIndex(selectedDate);
  const ddmm = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;
  const dayLabel = selectedDate === today ? t('training.progress_day') : ddmm(selectedDate);
  const weekLabel = weekStart(selectedDate) === weekStart(today)
    ? t('training.progress_week')
    : t('training.progress_week_of', { date: ddmm(weekStart(selectedDate)) });
  // #3401: the month card names the selected date's month — *This Month (MM/YYYY)*
  // for today's month, *MM/YYYY* for another — and reports that month's figures.
  const month = monthCardLabel(selectedDate, today);
  const monthLabel = month.current ? t('training.progress_this_month', { month: month.mmyyyy }) : month.mmyyyy;
  const monthCounts = month.current ? summary.month : progress.month;
  const [expandedExercise, setExpandedExercise] = useState<number | null>(null);
  const [detailsExercise, setDetailsExercise] = useState<BlockExercise | null>(null);
  const [videoExercise, setVideoExercise] = useState<BlockExercise | null>(null);
  const [logs, setLogs] = useState<Record<number, ExerciseLog[]>>({});
  const gym = useGymFormatSettings();
  const [draft, setDraft] = useState<EntryDraft>(emptyEntry);
  const [savingLog, setSavingLog] = useState(false);
  const [allBlockLogs, setAllBlockLogs] = useState<DayBlockLog[]>([]);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [resultInputs, setResultInputs] = useState<Record<number, string>>({});
  const [legendOpen, setLegendOpen] = useState(false);
  // #1224: the page has two tabs; My Training Plan stays the default.
  const [selectedTab, setTab] = useState<TrainingTab>('plan');
  // #3731 stage 4: each tab is a child flag of `member_web.my_products`; a tab
  // whose flag is off is neither drawn nor read. A superadmin acting as
  // themselves sees every tab, as with the page's own flag.
  const visibleTabs = visibleFlaggedTabs(TRAINING_TABS, MY_TRAINING_TAB_FLAGS,
    (key) => supportMode || isFeatureEnabled(featureFlags, key));
  const tab = resolveFlaggedTab(selectedTab, visibleTabs);
  const planVisible = visibleTabs.includes('plan');

  async function loadPlans() {
    if (!planVisible) { setLoading(false); return; }
    setLoading(true);
    try {
      setPlans(await apiFetch<TrainingPlan[]>('/me/training-plans'));
      const blockLogs = await apiFetch<DayBlockLog[]>('/me/workout-block-logs');
      setAllBlockLogs(blockLogs);
    } catch (err: any) { setMessage(err.message ?? t('common.error')); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    if (appLoading) return;
    if (!isLinked) { router.replace(`/${locale}`); return; }
    if (!supportMode && !isFeatureEnabled(featureFlags, 'member_web.my_products')) { router.replace(`/${locale}`); return; }
    loadPlans();
  }, [appLoading, isLinked, locale, supportMode, featureFlags]);

  // #3494: each block's credit on the selected date (Fully Done 1, Partially Done 0.5).
  const doneBlocks = useMemo(() => blockCredits(allBlockLogs, selectedDate), [allBlockLogs, selectedDate]);

  async function loadProgress(date: string) {
    requestedDate.current = date;
    try {
      const p = await apiFetch<TrainingProgress & { numbered?: NumberedWeek }>(`/me/training-progress?date=${date}`);
      if (requestedDate.current !== date) return; // a later day was picked meanwhile
      setProgress(p);
      setNumberedFor({ date, week: p.numbered ?? EMPTY_NUMBERED });
      if (p.today && p.today !== today) {
        // First answer: adopt the gym's today, and move the selection with it when it was still on the device's.
        if (selectedDate === today && dateFromLink.current === null) setSelectedDate(p.today);
        setToday(p.today);
      }
      const anchor = p.today ?? today;
      if (date === anchor) setSummary(p);
      else setSummary(await apiFetch<TrainingProgress>(`/me/training-progress?date=${anchor}`));
    } catch { /* progress is decoration; the workouts still render */ }
  }

  useEffect(() => {
    if (appLoading || !isLinked || !planVisible) return;
    loadProgress(selectedDate);
  }, [appLoading, isLinked, selectedDate, allBlockLogs, planVisible]);

  function onTouchEnd(e: React.TouchEvent) {
    if (!touchStart) return;
    const t0 = e.changedTouches[0];
    const delta = swipeWeekDelta(t0.clientX - touchStart.x, t0.clientY - touchStart.y);
    setTouchStart(null);
    if (delta !== 0) setSelectedDate((d) => stepWeek(d, delta, today));
  }

  async function loadLogs(we: BlockExercise) {
    try {
      const rows = await apiFetch<ExerciseLog[]>(`/me/exercise-logs?exercise=${we.exercise_id}&limit=${INLINE_LOG_LIMIT}`);
      setLogs((prev) => ({ ...prev, [we.id]: rows }));
    } catch (err: any) { setMessage(err.message ?? t('common.error')); }
  }

  function openExercise(we: BlockExercise) {
    if (expandedExercise === we.id) { setExpandedExercise(null); return; }
    setExpandedExercise(we.id);
    setDraft(emptyEntry());
    loadLogs(we);
  }

  // #1297: no Save button — the entry row is persisted as soon as focus leaves
  // it with the required input (reps) filled in. One entry is one record: Series is its
  // set count (#4720).
  async function commitDraft(we: BlockExercise) {
    const set = entrySet(draft);
    if (savingLog || !set) return;
    setSavingLog(true);
    try {
      await apiFetch('/me/exercise-logs', {
        method: 'POST',
        body: JSON.stringify({
          workout_exercise_id: we.id,
          logged_date: selectedDate,
          sets: [set],
        }),
      });
      setDraft(emptyEntry());
      await loadLogs(we);
      // #4719: a recorded exercise fixes the day's numbered workout.
      if (numbered.plans.length > 0) await loadProgress(requestedDate.current);
    } catch (err: any) { setMessage(err.message ?? t('common.error')); }
    finally { setSavingLog(false); }
  }

  // #3494: Fully Done / Partially Done. The API keeps one completion per block and date, so a
  // repeated click or a switch between the two replaces the level; the logs here follow it,
  // which re-reads the summary and repaints the day circle at once.
  async function markBlockDone(block: Block, level: BlockLevel) {
    setPending(true);
    try {
      await apiFetch('/me/workout-block-logs', {
        method: 'POST',
        body: JSON.stringify({
          workout_block_id: block.id,
          logged_date: selectedDate,
          level,
          result_value: resultUnitKey(block.result_unit) ? resultValueForPayload(resultInputs[block.id]) : null,
        }),
      });
      setAllBlockLogs((prev) => withBlockLevel(prev, block.id, selectedDate, level));
    } catch (err: any) { setMessage(err.message ?? t('common.error')); }
    finally { setPending(false); }
  }

  // #4719: the options are the selected date's; the selections cover its whole week.
  const numbered = numberedFor.date === selectedDate ? numberedFor.week : EMPTY_NUMBERED;
  const numberedSelections = numberedFor.week.week_start === weekStart(selectedDate) ? numberedFor.week.selections : [];
  const numberedLabel = (day: number, workoutId: number) => t('training.numbered_day_workout', {
    day, name: workoutNameById(plans, workoutId) ?? '',
  });

  // #4744: the weekday(s) of this week the workout is already saved for, other than the date on screen.
  const numberedAssignedLabel = (planId: number, workoutId: number) => {
    const dates = otherAssignedDates(numbered.selections, planId, workoutId, selectedDate);
    return dates.length > 0 ? t('training.numbered_assigned_on', { days: joinedList(dates.map((d) => dayText(locale, d, { weekday: 'long' })), locale) }) : null;
  };

  async function selectNumbered(planId: number, workoutId: number | null) {
    setSelecting(true);
    setMessage(null);
    try {
      await apiFetch('/me/workout-selections', {
        method: 'PUT',
        body: JSON.stringify({ training_plan_id: planId, date: selectedDate, workout_id: workoutId }),
      });
    } catch (err: any) { setMessage(err.message ?? t('common.error')); }
    // Read back either way: a refusal means the day's state here was out of date.
    await loadProgress(requestedDate.current);
    setSelecting(false);
  }

  const workoutsOn = (date: string) => plansOnDate(plans, date)
    .flatMap((p) => withoutUnselected(p.workouts ?? [], date, numberedSelections));

  // Flatten (plan, workout) pairs across all active plans, grouped by weekday like the old page.
  const workoutsForWeekday = useMemo(() => {
    const entries: { plan: TrainingPlan; workout: Workout }[] = [];
    for (const plan of plansOnDate(plans, selectedDate)) {
      for (const workout of withoutUnselected(plan.workouts ?? [], selectedDate, numberedSelections)) entries.push({ plan, workout });
    }
    const scheduled = entries.filter((e) => e.workout.scheduled_weekday === selectedWeekday);
    const unscheduled = entries.filter((e) => e.workout.scheduled_weekday === null);
    return [...scheduled, ...unscheduled];
  }, [plans, selectedWeekday, selectedDate, numberedFor]);

  if (loading) {
    return <main style={styles.container}>{linkedDateReader}<p style={styles.hint}>{t('training.loading')}</p></main>;
  }

  return (
    <main style={styles.container} onTouchStart={(e) => setTouchStart({ x: e.touches[0].clientX, y: e.touches[0].clientY })} onTouchEnd={onTouchEnd}>
      {linkedDateReader}

      <div role="tablist" style={styles.tabs}>
        {visibleTabs.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            style={{ ...styles.tab, ...(tab === id ? styles.tabActive : null) }}
          >
            {t(id === 'plan' ? 'training.tab_plan' : 'training.tab_progress')}
          </button>
        ))}
      </div>

      {tab === null ? null : tab === 'progress' ? <MemberProgress /> : (<>
      {message && <div style={styles.message}>{message}</div>}

      <TrainingSummaryCards cards={[
        { label: dayLabel, percent: progress.day.percent, detail: `${progress.day.completed}/${progress.day.total}` },
        { label: weekLabel, percent: progress.week.percent, detail: `${progress.week.completed}/${progress.week.total}` },
        { label: monthLabel, percent: monthCounts.percent, detail: `${monthCounts.completed}/${monthCounts.total}` },
      ]} />

      {/* #4719: why the week can be under 100 % while every day shown is complete. */}
      {numbered.missing.some((m) => workoutNameById(plans, m.workout_id) !== null) && (
        <ul style={styles.weekMissing} aria-label={weekLabel}>
          {numbered.missing.filter((m) => workoutNameById(plans, m.workout_id) !== null).map((m) => (
            <li key={m.workout_id}>
              {t('training.numbered_missing', { workout: numberedLabel(m.numbered_day, m.workout_id) })}
            </li>
          ))}
        </ul>
      )}

      <div style={styles.weekCard}>
        <div style={styles.weekNav}>
        <button type="button" onClick={() => setSelectedDate((d) => stepWeek(d, -1, today))}
                aria-label={t('training.week_prev')} title={t('training.week_prev')} style={styles.weekArrow}>‹</button>
        <div style={{ ...styles.weekdayBar, flex: 1, minWidth: 0 }} role="group" aria-label={t('training.week_nav_hint')}>
          {weekDates(selectedDate).map((date) => {
            const selected = date === selectedDate;
            const isTodayCell = date === today;
            const status = dayStatus(date, mondayIndex(date), today, workoutsOn(date), allBlockLogs);
            // #3494: the circle's green share is the day's completion (a future day keeps its colour).
            const completion = dayCompletion(date, mondayIndex(date), workoutsOn(date), allBlockLogs);
            const longDate = dayText(locale, date, { weekday: 'long', day: 'numeric', month: 'long' });
            return (
              <div key={date} style={styles.dayCell}>
                <button type="button" onClick={() => setSelectedDate(date)}
                        aria-pressed={selected} aria-current={isTodayCell ? 'date' : undefined}
                        aria-label={longDate}
                        title={isTodayCell ? t('training.today_marker') : undefined}
                        style={{ ...styles.dayBtn, ...(isTodayCell && !selected ? styles.dayBtnToday : {}), ...(selected ? styles.dayBtnActive : {}) }}>
                  <span style={styles.dayName}>{dayText(locale, date, { weekday: 'short' })}</span>
                  <span style={styles.dayNum}>{Number(date.slice(8, 10))}</span>
                </button>
                <button type="button" onClick={() => setLegendOpen(true)}
                        aria-label={`${longDate}: ${t(dayStatusKey(status))}. ${t('training.status_legend_open')}`}
                        title={t(dayStatusKey(status))} style={styles.statusBtn}>
                  <span aria-hidden="true" style={{ ...styles.statusDot, background: dayIndicatorBackground(status, completion, INDICATOR_COLORS) }} />
                  <span style={styles.srOnly}>{t(dayStatusKey(status))}</span>
                </button>
              </div>
            );
          })}
        </div>
        <button type="button" onClick={() => setSelectedDate((d) => stepWeek(d, 1, today))}
                aria-label={t('training.week_next')} title={t('training.week_next')} style={styles.weekArrow}>›</button>
        </div>
      </div>

      {legendOpen && (
        <TrainingStatusLegend title={t('training.status_legend_title')} closeLabel={t('training.status_legend_close')}
          items={DAY_STATUSES.map((st) => ({ status: st, label: t(`training.status_legend_${st}`) }))}
          onClose={() => setLegendOpen(false)} />
      )}

      {numbered.plans.filter((p) => plans.some((x) => x.id === p.training_plan_id)).map((p) => (
        <NumberedWorkoutSelect key={p.training_plan_id} id={`numbered-workout-${p.training_plan_id}`}
          label={numbered.plans.length > 1
            ? `${t('training.numbered_select')} · ${plans.find((x) => x.id === p.training_plan_id)?.name ?? ''}`
            : t('training.numbered_select')}
          placeholder={t('training.numbered_choose')} doneLabel={t('training.numbered_done')}
          lockedHint={t('training.numbered_locked')}
          options={p.options.map((o) => ({
            id: o.workout_id, label: numberedLabel(o.numbered_day, o.workout_id), done: o.done,
            assignedLabel: numberedAssignedLabel(p.training_plan_id, o.workout_id),
          }))}
          value={p.selected_workout_id} locked={p.locked} busy={selecting || pending || savingLog}
          onSelect={(workoutId) => selectNumbered(p.training_plan_id, workoutId)} />
      ))}

      {plans.length === 0 ? (
        <p style={styles.hint}>{t('training.empty')}</p>
      ) : workoutsForWeekday.length === 0 ? (
        plansOnDate(plans, selectedDate).some((p) => (p.workouts ?? []).some((w) => w.numbered_day != null)) ? null : <p style={styles.hint}>{t('training.no_plan_today')}</p>
      ) : (
        // #3465: My Nutrition's hierarchy — the plan's name once, then per Workout a
        // heading outside its panel (thumbnail, name, notes, done/total blocks).
        groupWorkoutsByPlan(workoutsForWeekday).map(({ plan, workouts }) => (
          <div key={plan.id} style={styles.planGroup}>
          <div>
            <h2 style={styles.planHeading}>{plan.name}</h2>
            {/* #4011 stage 4: the plan's Member Notes, in the member's language, as My Nutrition shows its plan's (#3491). */}
            <ExpandableNotes notes={plan.member_notes} style={styles.planNotes}
              expandLabel={t('training.plan_notes_expand')} collapseLabel={t('training.plan_notes_collapse')} />
          </div>
          {workouts.map((workout) => {
            const notes = workoutNotes(workout);
            const counter = workoutBlockCounter(workout, doneBlocks);
            return (
          <div key={workout.id} style={styles.workoutBlock}>
          <div style={styles.workoutHead}>
            <WorkoutThumbnail workout={workout} title={workout.name} />
            <div style={styles.workoutTitleBox}>
              <h3 style={styles.workoutName}>{workout.name}</h3>
              {notes && <p style={styles.workoutNotes}>{notes}</p>}
            </div>
            <span style={styles.workoutCounter} aria-label={t('training.blocks_done_aria', { done: counter.done, total: counter.total })}>
              {counter.done}/{counter.total}
            </span>
          </div>
          <section style={styles.planCard}>
            {(workout.blocks ?? []).map((block, blockIndex) => (
              <div key={block.id} style={blockIndex === 0 ? styles.firstBlockCard : styles.blockCard}>
                <div style={styles.blockHead}>
                  <div style={{ flex: 1 }}>
                    <div style={styles.blockName}>
                      {block.name ?? t(`training.block_type_${block.type.toLowerCase()}`)}
                      <span style={styles.blockTypeBadge}>
                        {t(`training.block_type_${block.type.toLowerCase()}`)}
                        {block.rounds ? ` · ${t('training.block_rounds', { count: block.rounds })}` : ''}
                      </span>
                      {blockLevelOn(doneBlocks, block.id) === 'done' && <span style={styles.doneChip}>✓ {t('training.done')}</span>}
                      {blockLevelOn(doneBlocks, block.id) === 'partial' && <span style={styles.partialChip}>{t('training.partially_done_state')}</span>}
                    </div>
                  </div>
                </div>

                <BlockExerciseCarousel
                  groupLabel={block.name ?? t(`training.block_type_${block.type.toLowerCase()}`)}
                  prevLabel={t('training.exercise_prev')} nextLabel={t('training.exercise_next')}
                  positionLabel={(i, n) => t('training.exercise_position', { current: i, total: n })}
                  cards={(block.exercises ?? []).map((we) => (
                  <div key={we.id} style={{ ...styles.exerciseCard, cursor: 'pointer' }} onClick={() => setDetailsExercise(we)}>
                    <ExerciseCardSummary exercise={we} onOpen={() => setDetailsExercise(we)} onPlay={() => setVideoExercise(we)}>
                      <span style={styles.exerciseMeta}>
                        {we.min_reps ?? '—'}{we.max_reps && we.max_reps !== we.min_reps ? `-${we.max_reps}` : ''} reps
                        {we.sets ? ` × ${we.sets} sets` : ''} · {we.rest_seconds ?? '—'}s
                      </span>
                    </ExerciseCardSummary>
                    <button type="button" onClick={(e) => { e.stopPropagation(); openExercise(we); }} aria-expanded={expandedExercise === we.id} style={{ ...styles.registerBtn, width: 'calc(100% - 24px)', margin: '8px 12px 12px' }}>
                      {t('training.register')}
                    </button>

                    {expandedExercise === we.id && (
                      <div style={styles.expandBody} onClick={(e) => e.stopPropagation()}>
                        <table style={styles.logTable}>
                          <thead>
                            <tr>
                              <th style={styles.logTh}>{t('training.log_date')}</th>
                              <th style={styles.logTh}>{t('training.weight')}</th>
                              <th style={styles.logTh}>{t('training.reps')}</th>
                              <th style={styles.logTh}>{t('training.series_count')}</th>
                              <th style={styles.logTh} />
                            </tr>
                          </thead>
                          <tbody>
                            <tr onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commitDraft(we); }}>
                              <td style={styles.logTd}>{t('training.new_entry')}</td>
                              {ENTRY_FIELDS.map(([field, key]) => (
                                <td key={field} style={styles.logTd}>
                                  <ExerciseEntryInput field={field} label={t(`training.${key}`)} draft={draft}
                                                      onChange={setDraft} onEnter={() => commitDraft(we)} />
                                </td>
                              ))}
                              <td style={styles.logTd}>
                                <button type="button" aria-label={t('training.add_log')} onClick={() => commitDraft(we)}
                                        disabled={savingLog || !entrySet(draft)} style={styles.addSetBtn}>+</button>
                              </td>
                            </tr>
                            {!seriesValid(draft.series) && (
                              <tr><td colSpan={5} role="alert" style={{ ...styles.logTd, color: memberTheme.statusError }}>{t('training.series_invalid', { max: SERIES_MAX })}</td></tr>
                            )}
                            {(logs[we.id] ?? []).map((log) => {
                              const sets = log.sets ?? [];
                              const isToday = String(log.logged_date).slice(0, 10) === today;
                              return (
                                <tr key={log.id}>
                                  <td style={styles.logTd}>
                                    {String(log.logged_date).slice(0, 10)}
                                    {isToday && <span style={styles.newChip}>{t('training.new_chip')}</span>}
                                  </td>
                                  <td colSpan={4} style={styles.logTd}>
                                    {sets.map((s) => t('training.sets_entry', { count: setsIn(s), values: entryValues(s, { kg: t('progress.unit_kg'), reps: t('progress.unit_reps') }, gym) })).join(' · ') || '—'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                  ))}
                />

                <div style={styles.blockDoneRow}>
                  {(() => {
                    const unitKey = resultUnitKey(block.result_unit);
                    if (!unitKey) return null;
                    return (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>{t('training.block_result')}:</span>
                        <input
                          type="number"
                          min="0"
                          inputMode="decimal"
                          aria-label={t('training.block_result')}
                          value={resultInputs[block.id] ?? ''}
                          onChange={(e) => setResultInputs({ ...resultInputs, [block.id]: e.target.value })}
                          style={styles.miniInput}
                        />
                        <span>{t(unitKey)}</span>
                      </label>
                    );
                  })()}
                  {(() => {
                    const level = blockLevelOn(doneBlocks, block.id);
                    const name = block.name ?? t(`training.block_type_${block.type.toLowerCase()}`);
                    return (<>
                      <button type="button" onClick={() => markBlockDone(block, 'done')} disabled={pending || level === 'done'}
                              aria-label={t('training.fully_done_aria', { name })} style={styles.blockDoneBtn}>
                        {t('training.fully_done')}
                      </button>
                      <button type="button" onClick={() => markBlockDone(block, 'partial')} disabled={pending || level === 'partial'}
                              aria-label={t('training.partially_done_aria', { name })} style={styles.blockPartialBtn}>
                        {t('training.partially_done')}
                      </button>
                    </>);
                  })()}
                </div>
              </div>
            ))}
          </section>
          </div>
            );
          })}
          </div>
        ))
      )}
      <StandaloneExercises date={selectedDate} />
      {detailsExercise && (
        <ExerciseDetailsDialog exercise={detailsExercise} description={detailsExercise.exercise_description ?? null} onClose={() => setDetailsExercise(null)} />
      )}
      {videoExercise?.exercise_video_url && (
        <ExerciseVideoViewer url={videoExercise.exercise_video_url} poster={exerciseVideoPosterUrl(videoExercise)} name={videoExercise.exercise_name} onClose={() => setVideoExercise(null)} />
      )}
      </>)}
    </main>
  );
}

const INDICATOR_COLORS = { success: memberTheme.statusSuccess, error: memberTheme.statusError, status: DAY_STATUS_COLOR };

const styles: Record<string, React.CSSProperties> = {
  container: { padding: 16, maxWidth: 720, margin: '0 auto' },
  message: { ...noticeStyle('success'), marginBottom: 12 },
  weekMissing: { listStyle: 'none', margin: '-6px 0 16px', padding: 0, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, color: memberTheme.textSecondary },
  weekCard: { ...sectionCardStyle, padding: 10, marginBottom: 20 },
  weekNav: { display: 'flex', alignItems: 'flex-start', gap: 4 },
  weekArrow: { background: 'none', border: 'none', color: memberTheme.text, fontSize: 24, lineHeight: 1, padding: '6px 8px', minWidth: 36, minHeight: 36, cursor: 'pointer' },
  weekdayBar: { display: 'flex', justifyContent: 'space-between', gap: 4 },
  dayCell: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, position: 'relative' },
  dayBtn: { width: '100%', maxWidth: 48, borderRadius: 10, padding: '6px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, background: memberTheme.contentSurface, color: memberTheme.textMuted, border: `1px solid ${memberTheme.separator}`, fontSize: 14, fontWeight: 600, cursor: 'pointer' },
  dayBtnToday: { borderColor: memberTheme.primaryButton, color: memberTheme.text },
  dayBtnActive: { background: memberTheme.primaryButton, color: memberTheme.primaryButtonText, borderColor: memberTheme.primaryButton },
  dayName: { fontSize: 11, fontWeight: 600, textTransform: 'capitalize' },
  dayNum: { fontSize: 16, fontWeight: 700 },
  statusBtn: { background: 'none', border: 'none', padding: 6, cursor: 'pointer', display: 'flex' },
  statusDot: { width: 12, height: 12, borderRadius: '50%', display: 'block' },
  srOnly: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' },
  planCard: { ...sectionCardStyle, padding: 16, margin: 0 },
  planGroup: { display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 16 },
  planNotes: { margin: '6px 0 0', fontSize: 14, lineHeight: 1.45, color: memberTheme.textSecondary },
  planHeading: { margin: 0, fontSize: 13, fontWeight: 700, color: memberTheme.title2, fontFamily: memberTheme.title2Font, textTransform: 'uppercase', letterSpacing: '0.05em', overflowWrap: 'anywhere' },
  workoutBlock: { display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 14 },
  workoutHead: { display: 'flex', alignItems: 'center', gap: 14 },
  workoutTitleBox: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 },
  workoutName: { margin: 0, fontSize: 22, fontWeight: 700, lineHeight: 1.2, color: memberTheme.title2, fontFamily: memberTheme.title2Font, overflowWrap: 'anywhere' },
  workoutNotes: { margin: 0, fontSize: 13, color: memberTheme.textMuted, overflowWrap: 'anywhere', whiteSpace: 'pre-line' },
  workoutCounter: { flexShrink: 0, fontSize: 16, fontWeight: 700, color: memberTheme.text, fontVariantNumeric: 'tabular-nums' },
  firstBlockCard: {},
  blockCard: { borderTop: `1px solid ${memberTheme.separator}`, paddingTop: 10, marginTop: 10 },
  blockHead: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 },
  blockName: { fontSize: 14, fontWeight: 700, color: memberTheme.text, display: 'flex', alignItems: 'center', gap: 8 },
  blockTypeBadge: {
    fontSize: 11, fontWeight: 600, borderRadius: 999, padding: '2px 8px',
    color: memberTheme.title2,
    background: `color-mix(in srgb, ${memberTheme.title2} 12%, ${memberTheme.surface})`,
  },
  exerciseCard: { marginTop: 8, padding: 0, overflow: 'hidden', borderRadius: 12, border: `1px solid ${memberTheme.separator}`, background: memberTheme.contentSurface },
  registerBtn: { ...primaryButtonStyle, display: 'block', boxSizing: 'border-box', maxWidth: '100%', width: '100%', margin: '8px 0 0', padding: '10px 14px', borderRadius: 8, fontSize: 14, fontWeight: 600 },
  doneChip: { fontSize: 11, fontWeight: 600, borderRadius: 999, padding: '2px 8px', color: memberTheme.statusSuccess, background: `color-mix(in srgb, ${memberTheme.statusSuccess} 12%, ${memberTheme.surface})` },
  newChip: { marginLeft: 6, fontSize: 10, fontWeight: 600, borderRadius: 999, padding: '1px 6px', color: memberTheme.title2, background: `color-mix(in srgb, ${memberTheme.title2} 12%, ${memberTheme.surface})` },
  logTable: { width: '100%', borderCollapse: 'collapse', fontSize: 13, color: memberTheme.text },
  logTh: { textAlign: 'left', fontSize: 11, fontWeight: 600, color: memberTheme.textMuted, padding: '2px 4px' },
  logTd: { padding: '4px', borderTop: `1px solid ${memberTheme.separator}` },
  exerciseMeta: { fontSize: 12, color: memberTheme.textMuted },
  expandBody: { margin: '10px 12px 12px', padding: 10, background: memberTheme.pageBackground, borderRadius: 8 },
  miniInput: { ...inputStyle, width: 56, minWidth: 0, boxSizing: 'border-box', padding: '6px 8px', borderRadius: 4, fontSize: 14 },
  addSetBtn: { ...secondaryButtonStyle, padding: '8px 14px', borderRadius: 6, fontSize: 13, fontWeight: 600 },
  blockDoneRow: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' },
  blockDoneBtn: { ...primaryButtonStyle, padding: '8px 14px', borderRadius: 6, fontSize: 13, fontWeight: 600 },
  blockPartialBtn: { ...secondaryButtonStyle, padding: '8px 14px', borderRadius: 6, fontSize: 13, fontWeight: 600 },
  partialChip: { ...statusPillStyle(statusTone('scheduled')), fontSize: 11, padding: '2px 8px' },
  hint: { color: memberTheme.textMuted, fontSize: 14, textAlign: 'center', margin: '20px 0' },
  tabs: { display: 'flex', gap: 8, margin: '12px 0', overflowX: 'auto' },
  tab: { ...secondaryButtonStyle, padding: '8px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', opacity: 0.7 },
  tabActive: { ...primaryButtonStyle, opacity: 1 },
};
