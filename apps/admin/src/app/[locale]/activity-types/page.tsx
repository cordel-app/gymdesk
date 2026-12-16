'use client';

import React, { useEffect, useRef, useState } from 'react';
import { serviceNameWithCapacity } from '@/lib/serviceCapacity';
import { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { formatGymDate, formatGymDateOnly, formatGymDateTime } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import { CrudModal } from '@/components/CrudModal';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { ActivityMetaIcon } from '@/components/ActivityMetaIcon';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusFilter } from '@/components/StatusFilter';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { cardSurfaceStyle, primaryActionColors, primaryBtnSmall, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import { CalendarSectionTabs } from '@/components/CalendarSectionTabs';
import { MemberMultiSelect } from '../calendar/MemberMultiSelect';
import type { MemberResult } from '../calendar/MemberSearchInput';
import { WAITLIST_MODES } from '@/lib/waitlistModes';
import { ActivityImageField } from '@/components/ActivityImageField';
import { MemberImagePreview, memberImagePreviewSrc } from '@/components/MemberImageField';
import { MemberAvatar } from '@/components/MemberAvatar';
import { CardGrid, CardSquareImage } from '@/components/CardGrid';
import { PromotionImageModal as ActivityImageModal } from '../promotions/PromotionImageModal';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import {
  bodyTextColor, cardBackgroundColor, dashedAddBtnStyle, errorTextColor, formCheckboxLabelStyle, formControlStyle,
  formFieldLabelStyle, formHelpTextStyle, formValueStyle, inlineActionsRowStyle, mutedTextColor, rowRemoveBtnStyle,
  inputControlColors, secondaryBtnSmall, secondaryTextColor, separatorColor,
} from '@/components/formChrome';
import { bookingAccessLabelKey } from './bookingAccess';
import { ActivityGeneralLayout } from './ActivityGeneralLayout';
import { StatusToggle } from '@/components/StatusToggle';
import { IntensitySlider } from './IntensitySlider';
import { EventLocationRadios } from '../../../components/EventLocationRadios';
import { centerForLocation, eventLocationLabelKey, spaceForLocation, toEventLocationType, type EventLocationType } from '../../../lib/eventLocation';
import { bufferFormValue, intensityText, selectionsForCenter, totalReservedMinutes, type ActivityGeneralField, type ActivityGeneralFieldSpec } from './activityProfile';
import { detailCollectionState, detailIdsToRefetch } from './activityDetailCache';
import { cardScheduleSummary, DEFAULT_ACTIVITY_STATUS_FILTER, matchesActivityStatusFilter, type CardScheduleEntry } from './activityCardSummary';
import { MultilingualTextControl } from '@/components/MultilingualTextControl';
import {
  localizedText, pickTextLocale, rowTextValues, textValues, toMultilingualTexts, toTranslationsPayload,
  type MultilingualField, type MultilingualLocale, type MultilingualTexts, type TextTranslations,
} from '@/lib/multilingualText';

// ─── Types ────────────────────────────────────────────────────────────────────

interface ActivityType {
  id: number;
  gym_id: string;
  name: string;
  description: string | null;
  /** #4062: Name and Description in the other languages (`{ es: { name, description } }`). */
  translations?: TextTranslations | null;
  duration_minutes: number;
  /** #4152: minutes reserved after each session; not part of the class. */
  buffer_minutes?: number | null;
  intensity_level: number | null;
  max_capacity: number;
  default_space_id: number | null;
  default_space_name: string | null;
  default_center_id: number | null;
  default_center_name: string | null;
  /** #3742: physical (default) or online. */
  location_type?: EventLocationType;
  default_trainer_membership_id: number | null;
  default_trainer_name: string | null;
  color: string | null;
  image_url: string | null;
  status: 'active' | 'inactive';
  public_event: boolean;
  waitlist_mode: 'disabled' | 'open' | 'closed';
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  // #4153: the list read carries the rules so the Cards view can summarise them.
  schedule_rules?: ScheduleRule[];
  modified_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
}

/** The 256 × 256 thumbnail beside a WebP master; a legacy master has none and is drawn as is. */
function activityThumb(imageUrl: string | null): string | null {
  if (!imageUrl) return null;
  return /\.webp(\?.*)?$/i.test(imageUrl) ? imageUrl.replace(/\.webp(\?.*)?$/i, '-thumbnail.webp$1') : imageUrl;
}

interface ScheduleRule {
  id: number;
  activity_type_id: number;
  type: 'one_off' | 'weekly' | 'monthly';
  start_date: string;
  end_date: string | null;
  weekday: number | null;   // monthly only
  weekdays: number[] | null; // weekly only
  ordinal: 'first' | 'second' | 'third' | 'fourth' | 'fifth' | 'last' | null;
  start_time: string;
  end_time: string;
  member_ids: number[];
}

interface Center { id: number; name: string; }
interface Space { id: number; name: string; center_id: number; }
interface Trainer { gym_membership_id: number; name: string; }
// #973 stage 1: the Professional Services an activity names as its booking
// requirement — the gym's own catalogue (`/professional-services`), never a
// list of this page's own.
interface ProfessionalService { id: number; name: string; is_system: number; status: 'active' | 'inactive'; max_capacity?: number | null; min_participants?: number | null; display_name?: string | null; }

const STATUSES = ['active', 'inactive'] as const;
// #980 stage 2: the same vocabulary the calendar event panel offers for an
// occurrence's override, so it is declared once in `lib/waitlistModes.ts`.
const RULE_TYPES = ['one_off', 'weekly', 'monthly'] as const;
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6].map((value) => ({ value })); // labels via tWeekday(String(value))
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'last'] as const;

const emptyEditForm = {
  name: '',
  description: '',
  /** #4062: the other languages of Name and Description. */
  tr: toMultilingualTexts('', '', null).tr,
  duration_minutes: '',
  buffer_minutes: '0',
  max_capacity: '',
  intensity_level: '',
  status: 'active' as ActivityType['status'],
  default_center_id: '',
  location_type: 'physical' as EventLocationType,
  default_space_id: '',
  default_trainer_membership_id: '',
  color: '',
  public_event: true,
  /** #2558: derived from public_event + eligible services; saved back as those two. */
  booking_type: 'public' as 'public' | 'services' | 'private',
  waitlist_mode: 'disabled' as ActivityType['waitlist_mode'],
};
type EditForm = typeof emptyEditForm;

const emptyRuleForm = {
  type: 'one_off' as ScheduleRule['type'],
  start_date: '',
  end_date: '',
  weekday: '',     // monthly only
  weekdays: [] as number[], // weekly only
  ordinal: '',
  start_time: '',
  end_time: '',
};
type RuleForm = typeof emptyRuleForm;

type InlineNew = {
  name: string;
  /** #4062: the create row's Name is multilingual too (it has no Description). */
  description: string;
  tr: MultilingualTexts['tr'];
  duration_minutes: string;
  /** #4152 */
  buffer_minutes: string;
  max_capacity: string;
  color: string;
  /** #3742 */
  location_type: EventLocationType;
  /** #1373: the prepared 1080 × 1080 PNG, held until the activity exists. */
  image: Blob | null;
  saving: boolean;
  error: string | null;
};

// ─── Page ─────────────────────────────────────────────────────────────────────

// ─── List columns ─────────────────────────────────────────────────────────────

/**
 * #1011 stage 3 — the row and the header band are laid out from one declaration
 * rather than restating widths at each other (#637's shape). This list is why
 * the declaration is worth having: the header collapsed the chevron and the `⋮`
 * into one 68px cell while the row rendered two, so every title after Colour sat
 * a few pixels off its own values.
 *
 * `mobile` says what each column is on a phone. The Activity Type's name is the
 * row's identity and its status is the one state worth seeing without tapping;
 * the colour, the author, the date and the two defaults are read in the
 * expanded card.
 */
interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `activity_types` namespace. Absent = no title. */
  labelKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
}

const LIST_COLUMNS: ListColumn[] = [
  { key: 'name', labelKey: 'col_name', width: 140, grow: 2, mobile: 'name' },
  { key: 'description', labelKey: 'col_description', width: 160, grow: 3, mobile: 'secondary' },
  { key: 'color', labelKey: 'col_color', width: 90, mobile: 'secondary' },
  { key: 'created_by', labelKey: 'col_created_by', width: 110, mobile: 'secondary' },
  { key: 'created_at', labelKey: 'col_created_at', width: 100, mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 90, mobile: 'keep' },
  { key: 'default_center', labelKey: 'col_default_center', width: 120, mobile: 'secondary' },
  { key: 'default_trainer', labelKey: 'col_default_trainer', width: 120, mobile: 'secondary' },
  // The chevron is the row's own affordance rather than a value, so it stays.
  { key: 'expand', width: 14, mobile: 'keep' },
  { key: 'actions', width: 44, mobile: 'actions' },
];

/** The mobile class a column's header cell and its row cells share (#1011). */
const CELL_CLASS = listCellClasses(LIST_COLUMNS);

const LIST_COLUMN_GAP = 10;
/** This list's own horizontal inset — a card row. */
const ROW_PADDING_X = 16;

const LIST_GRID_COLUMNS = LIST_COLUMNS
  .map((c) => (c.grow ? `minmax(${c.width}px, ${c.grow}fr)` : `${c.width}px`))
  .join(' ');

/** Tracks + gaps + a row's horizontal padding: below this the list scrolls. */
const LIST_MIN_WIDTH =
  LIST_COLUMNS.reduce((sum, c) => sum + c.width, 0)
  + LIST_COLUMN_GAP * (LIST_COLUMNS.length - 1)
  + ROW_PADDING_X * 2;

export default function ActivityTypesPage() {
  const t = useTranslations('activity_types');
  const gymFmt = useGymFormatSettings();
  const ts = useTranslations('activity_types.schedule');
  const tStatus = useTranslations('status');
  const tCommon = useTranslations('common');
  const tWeekday = useTranslations('weekday');
  const tWeekdayShort = useTranslations('weekday_short');
  const locale = useLocale();
  // #4062: Name and Description show, and the forms edit, the staff member's
  // language (else English, else the first with text, `pickTextLocale()`); the
  // globe opens every language.
  const activityName = (row: Pick<ActivityType, 'name' | 'description' | 'translations'>) =>
    localizedText(rowTextValues(row, 'name'), locale) || row.name;
  const activityDescription = (row: Pick<ActivityType, 'name' | 'description' | 'translations'>) =>
    localizedText(rowTextValues(row, 'description'), locale) || null;
  const textLocalesFor = (texts: MultilingualTexts): Record<MultilingualField, MultilingualLocale> => ({
    name: pickTextLocale(textValues(texts, 'name'), locale),
    description: pickTextLocale(textValues(texts, 'description'), locale),
  });
  const [editTextLocale, setEditTextLocale] = useState<Record<MultilingualField, MultilingualLocale>>({ name: 'en', description: 'en' });
  const [newTextLocale, setNewTextLocale] = useState<MultilingualLocale>('en');
  const textLabels = (field: MultilingualField) => {
    const name = t(field === 'name' ? 'label_name' : 'label_description');
    return {
      field: name, open: t('translations_open', { field: name }), title: t('translations_title', { field: name }),
      save: t('translations_save'), cancel: t('translations_cancel'), close: t('translations_close'),
    };
  };
  const router = useRouter();
  const { apiFetch, uploadFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading, isSuperadmin } = useGym();
  const { toast } = useToast();

  const isAdmin = isSuperadmin || activeGym?.role === 'admin';
  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('ORGANIZATION');

  const [rows, setRows] = useState<ActivityType[]>([]);
  const [centers, setCenters] = useState<Center[]>([]);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [trainers, setTrainers] = useState<Trainer[]>([]);
  const [professionalServices, setProfessionalServices] = useState<ProfessionalService[]>([]);
  const [loading, setLoading] = useState(true);
  // #4153: a fresh load shows Active activities; `''` (All) stays one choice away.
  const [statusFilter, setStatusFilter] = useState<string>(DEFAULT_ACTIVITY_STATUS_FILTER);
  const [centerFilter, setCenterFilter] = useState('');
  const [spaceFilter, setSpaceFilter] = useState('');
  const [trainerFilter, setTrainerFilter] = useState('');
  // #1389: the page loads every activity once and narrows it here, so the
  // summary cards stay gym-wide whatever the filters say.
  const [search, setSearch] = useState('');
  // The Cards/List switch and its saved choice are Exercises' own (#1531).
  const [view, setView] = useExerciseViewMode();

  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [rulesMap, setRulesMap] = useState<Map<number, ScheduleRule[]>>(new Map());
  const [loadingRules, setLoadingRules] = useState<Set<number>>(new Set());
  const [imageFor, setImageFor] = useState<ActivityType | null>(null);
  const [eligibleServicesMap, setEligibleServicesMap] = useState<Map<number, ProfessionalService[]>>(new Map());
  // #4069: the cards expanded when `load()` clears the detail caches, read after its await.
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  // Edit general fields
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EditForm>(emptyEditForm);
  const [editSelectedServices, setEditSelectedServices] = useState<Set<number>>(new Set());
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // #3738: the Default Trainer options for the Center chosen in the open form,
  // narrowed by the API (`GET /trainers?center_id=`); null = no Center chosen
  // (every trainer is offered) or still loading.
  const [centerTrainers, setCenterTrainers] = useState<Trainer[] | null>(null);
  const centerTrainersFor = useRef<string>('');
  // #1373: a staged image whose upload failed right after the activity was created.
  const [imageRetry, setImageRetry] = useState<{ activityId: number; file: Blob; error: string } | null>(null);

  // Inline new row
  const [inlineNew, setInlineNew] = useState<InlineNew | null>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  // Details modal
  const [details, setDetails] = useState<ActivityType | null>(null);

  // Delete confirm
  const [deleting, setDeleting] = useState<ActivityType | null>(null);

  // Schedule rule management
  const [addingRuleFor, setAddingRuleFor] = useState<number | null>(null);
  const [addRuleForm, setAddRuleForm] = useState<RuleForm>(emptyRuleForm);
  const [editingRuleId, setEditingRuleId] = useState<number | null>(null);
  const [editRuleForm, setEditRuleForm] = useState<RuleForm>(emptyRuleForm);
  const [ruleSaving, setRuleSaving] = useState(false);
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [addRuleMembers, setAddRuleMembers] = useState<MemberResult[]>([]);
  const [editRuleMembers, setEditRuleMembers] = useState<MemberResult[]>([]);

  // #482: booked-occurrence protection — a PUT/DELETE that would cancel an
  // already-booked future occurrence comes back as 409 booked_occurrences_impacted;
  // these hold the confirmation prompt until staff explicitly proceeds.
  const [editRuleConflict, setEditRuleConflict] = useState<{ actId: number; ruleId: number; message: string } | null>(null);
  // #2292: trainer/space overlaps need explicit confirmation before the save.
  const [overlapConflict, setOverlapConflict] = useState<{ actId: number; ruleId: number | null; conflicts: OverlapConflictItem[] } | null>(null);
  const overlapAcceptedRef = useRef(false);
  const [deleteRuleConflict, setDeleteRuleConflict] = useState<{ actId: number; ruleId: number; message: string } | null>(null);

  // #503 stage 3: editing a field that's copied onto future calendar_events (space,
  // trainer, center, color, capacity) comes back as 409 future_events_impacted until
  // staff explicitly confirms the propagation.
  const [saveConflict, setSaveConflict] = useState<{ row: ActivityType; message: string } | null>(null);
  // #2324: deactivating or deleting an Activity discontinues its future events;
  // the API answers 409 with the counts until the admin confirms.
  const [discontinueConflict, setDiscontinueConflict] = useState<
    { kind: 'save' | 'delete' | 'status'; row: ActivityType; events: number; booked: number } | null
  >(null);
  // #4063: the Activity whose read-only Status toggle is persisting.
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);
  // #3085: "Apply to future events" — the API answers 409 with the booking
  // impact when the Professional Service change would cancel bookings.
  const [applyConflict, setApplyConflict] = useState<{ row: ActivityType; events: number; bookings: number } | null>(null);

  useEffect(() => {
    if (gymLoading) return;
    if (!canRead) { router.replace(`/${locale}`); return; }
  }, [gymLoading, canRead]);

  useEffect(() => { if (!gymLoading && canRead) load(); }, [activeGymId, gymLoading]);

  // #3738: reload the Center's trainers whenever the open form's Center moves.
  useEffect(() => {
    const centerId = editingId !== null ? editForm.default_center_id : '';
    centerTrainersFor.current = centerId;
    setCenterTrainers(null);
    if (!centerId) return;
    apiFetch<Trainer[]>(`/trainers?center_id=${encodeURIComponent(centerId)}`)
      .then((list) => { if (centerTrainersFor.current === centerId) setCenterTrainers(list); })
      .catch(() => { if (centerTrainersFor.current === centerId) setCenterTrainers([]); });
  }, [editingId, editForm.default_center_id]);

  /**
   * #3738: picking another Center keeps a Space or Default Trainer only while
   * it is still one of that Center's options. The trainer is judged once the
   * Center's list has loaded.
   */
  async function changeCenter(centerId: string) {
    setEditForm((f) => ({ ...f, ...selectionsForCenter(f, centerId, spaces, null) }));
    if (!centerId) return;
    try {
      const list = await apiFetch<Trainer[]>(`/trainers?center_id=${encodeURIComponent(centerId)}`);
      const ids = list.map((tr) => tr.gym_membership_id);
      setEditForm((f) => (f.default_center_id === centerId ? { ...f, ...selectionsForCenter(f, centerId, spaces, ids) } : f));
    } catch { /* the options effect reports nothing either; the API still validates the save */ }
  }

  async function load() {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const [at, ct, sp, tr, ps] = await Promise.all([
        apiFetch<ActivityType[]>('/activity-types'),
        apiFetch<Center[]>('/centers'),
        apiFetch<Space[]>('/spaces'),
        apiFetch<Trainer[]>('/trainers'),
        apiFetch<ProfessionalService[]>('/professional-services'),
      ]);
      setRows(at); setCenters(ct); setSpaces(sp); setTrainers(tr); setProfessionalServices(ps);
      // Clear rules/eligible-services cache on reload, then fetch them again
      // for every card still expanded (#4069): a cleared entry reads as
      // loading, never as an empty collection.
      setRulesMap(new Map());
      setEligibleServicesMap(new Map());
      for (const id of detailIdsToRefetch(expandedRef.current, at)) {
        fetchRules(id);
        fetchEligibleServices(id);
      }
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }

  // ─── Expand / detail fetch ───────────────────────────────────────────────────

  async function toggleExpand(id: number) {
    if (editingId === id) return;
    const next = new Set(expanded);
    if (next.has(id)) {
      next.delete(id);
      setExpanded(next);
      return;
    }
    next.add(id);
    setExpanded(next);
    if (!rulesMap.has(id)) {
      await fetchRules(id);
    }
    if (!eligibleServicesMap.has(id)) {
      await fetchEligibleServices(id);
    }
  }

  async function fetchRules(id: number) {
    setLoadingRules((prev) => new Set([...prev, id]));
    try {
      const detail = await apiFetch<ActivityType & { schedule_rules: ScheduleRule[] }>(`/activity-types/${id}`);
      setRulesMap((prev) => new Map([...prev, [id, detail.schedule_rules ?? []]]));
    } catch {
      setRulesMap((prev) => new Map([...prev, [id, []]]));
    } finally {
      setLoadingRules((prev) => { const s = new Set(prev); s.delete(id); return s; });
    }
  }

  // #973 stage 1: which Professional Services may book this activity type when
  // it is not public (a member qualifies by holding sessions for one of them;
  // naming none leaves the activity open to every member).
  async function fetchEligibleServices(id: number): Promise<ProfessionalService[]> {
    try {
      const services = await apiFetch<ProfessionalService[]>(`/activity-types/${id}/eligible-professional-services`);
      setEligibleServicesMap((prev) => new Map([...prev, [id, services]]));
      return services;
    } catch {
      setEligibleServicesMap((prev) => new Map([...prev, [id, []]]));
      return [];
    }
  }

  /** The row the image routes answer with replaces the listed one (no reload: the form stays open). */
  function applyImageChange(updated: unknown) {
    const next = updated as ActivityType;
    setRows((prev) => prev.map((r) => (r.id === next.id ? { ...r, image_url: next.image_url, modified_at: next.modified_at } : r)));
  }

  // ─── Inline new ─────────────────────────────────────────────────────────────

  function openInlineNew() {
    const texts = toMultilingualTexts('', '', null);
    setInlineNew({ ...texts, duration_minutes: '', buffer_minutes: '0', max_capacity: '', color: '', location_type: 'physical', image: null, saving: false, error: null });
    setNewTextLocale(pickTextLocale(textValues(texts, 'name'), locale));
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  async function saveInlineNew() {
    if (!inlineNew || !activeGymId) return;
    if (!inlineNew.name.trim() || !inlineNew.duration_minutes.trim() || !inlineNew.max_capacity.trim()) {
      setInlineNew({ ...inlineNew, error: t('error_required') });
      return;
    }
    if (bufferFormValue(inlineNew.buffer_minutes) == null) {
      setInlineNew({ ...inlineNew, error: t('error_buffer_time') });
      return;
    }
    setInlineNew({ ...inlineNew, saving: true, error: null });
    try {
      const created = await apiFetch<ActivityType>('/activity-types', {
        method: 'POST',
        body: JSON.stringify({
          name: inlineNew.name.trim(),
          translations: toTranslationsPayload(inlineNew.tr),
          duration_minutes: parseInt(inlineNew.duration_minutes, 10),
          buffer_minutes: bufferFormValue(inlineNew.buffer_minutes),
          max_capacity: parseInt(inlineNew.max_capacity, 10),
          color: inlineNew.color || null,
          location_type: inlineNew.location_type,
        }),
      });
      // #1373 §2: the key needs the activity's id, so a staged image is uploaded
      // right after the save. A failed upload never discards the new activity:
      // it opens in Edit mode with the error and a Retry.
      let uploadFailure: string | null = null;
      if (inlineNew.image) {
        try {
          await uploadFetch(`/activity-types/${created.id}/image`, inlineNew.image);
        } catch (err: any) {
          uploadFailure = err.message ?? t('image_created_upload_failed');
        }
      }
      setInlineNew(null);
      await load();
      if (uploadFailure && inlineNew.image) {
        setImageRetry({ activityId: created.id, file: inlineNew.image, error: `${t('image_created_upload_failed')} ${uploadFailure}` });
        await openEdit(created);
      }
    } catch (err: any) {
      setInlineNew({ ...inlineNew, saving: false, error: err.message ?? t('error_generic') });
    }
  }

  // ─── Edit ─────────────────────────────────────────────────────────────────

  // #2686: Public / restricted by Professional Service / private event.
  function bookingAccessText(row: ActivityType): string {
    const key = bookingAccessLabelKey(!!row.public_event, eligibleServicesMap.get(row.id));
    return key ? t(key) : '—';
  }

  async function openEdit(row: ActivityType) {
    // Editing happens in the List view only; Edit from a card switches to it (#1744).
    setView('list');
    setEditingId(row.id);
    resetScheduleEditing();
    const texts = toMultilingualTexts(row.name, row.description, row.translations);
    setEditTextLocale(textLocalesFor(texts));
    setEditForm({
      name: row.name,
      description: row.description ?? '',
      tr: texts.tr,
      duration_minutes: String(row.duration_minutes),
      buffer_minutes: String(row.buffer_minutes ?? 0),
      max_capacity: String(row.max_capacity),
      intensity_level: row.intensity_level ? String(row.intensity_level) : '',
      status: row.status,
      default_center_id: row.default_center_id ? String(row.default_center_id) : '',
      location_type: toEventLocationType(row.location_type),
      default_space_id: row.default_space_id ? String(row.default_space_id) : '',
      default_trainer_membership_id: row.default_trainer_membership_id ? String(row.default_trainer_membership_id) : '',
      color: row.color ?? '',
      public_event: row.public_event,
      booking_type: row.public_event ? 'public' : 'private',
      waitlist_mode: row.waitlist_mode,
    });
    setEditError(null);
    setExpanded((prev) => new Set([...prev, row.id]));
    if (!rulesMap.has(row.id)) await fetchRules(row.id);
    const services = eligibleServicesMap.get(row.id) ?? (await fetchEligibleServices(row.id));
    setEditSelectedServices(new Set(services.map((p) => p.id)));
    setEditForm((f) => (f.public_event || services.length === 0 ? f : { ...f, booking_type: 'services' }));
    // The row is rendered by now (List view, expanded, editing): bring it into view.
    requestAnimationFrame(() => {
      document.getElementById(`activity-card-${row.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  /**
   * The services the picker offers for an activity: every one active for the
   * gym, plus any the activity already names that the gym has since switched
   * off — rendered disabled so the stored value still reads correctly.
   */
  const svcLabel = (p: ProfessionalService) =>
    serviceNameWithCapacity(p.display_name || p.name, p, (key, values) => t(key as any, values as any));

  function selectableServices(activityTypeId: number): ProfessionalService[] {
    const stored = eligibleServicesMap.get(activityTypeId) ?? [];
    const active = professionalServices.filter((p) => p.status === 'active');
    const activeIds = new Set(active.map((p) => p.id));
    return [...active, ...stored.filter((p) => !activeIds.has(p.id))];
  }

  function cancelEdit() {
    setEditingId(null);
    setImageRetry(null);
    setEditError(null);
    resetScheduleEditing();
  }

  /**
   * #1029: leaving Edit mode leaves no schedule editing behind — an open rule
   * editor, a half-filled `+ Add schedule rule` or a pending #482 confirmation
   * would otherwise still be mounted the next time the card is expanded, in a
   * mode that is supposed to hold no control at all.
   */
  function resetScheduleEditing() {
    setAddingRuleFor(null);
    setEditingRuleId(null);
    setRuleError(null);
    setEditRuleConflict(null);
    setDeleteRuleConflict(null);
  }

  async function handleSave(
    row: ActivityType, confirmPropagate = false, confirmDiscontinue = false,
    applyFuture = false, confirmCancelBookings = false,
  ) {
    if (!editForm.name.trim() || !editForm.duration_minutes.trim() || !editForm.max_capacity.trim()) {
      setEditError(t('error_required')); return;
    }
    if (bufferFormValue(editForm.buffer_minutes) == null) {
      setEditError(t('error_buffer_time')); return;
    }
    if (editForm.booking_type === 'services' && editSelectedServices.size === 0) {
      setEditError(t('error_services_required')); return;
    }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`/activity-types/${row.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editForm.name.trim(),
          description: editForm.description.trim() || null,
          translations: toTranslationsPayload(editForm.tr),
          duration_minutes: parseInt(editForm.duration_minutes, 10),
          buffer_minutes: bufferFormValue(editForm.buffer_minutes),
          max_capacity: parseInt(editForm.max_capacity, 10),
          intensity_level: editForm.intensity_level ? parseInt(editForm.intensity_level, 10) : null,
          status: editForm.status,
          default_center_id: centerForLocation(editForm.location_type, editForm.default_center_id) ? parseInt(editForm.default_center_id, 10) : null,
          location_type: editForm.location_type,
          default_space_id: spaceForLocation(editForm.location_type, editForm.default_space_id)
            ? parseInt(editForm.default_space_id, 10) : null,
          default_trainer_membership_id: editForm.default_trainer_membership_id
            ? parseInt(editForm.default_trainer_membership_id, 10) : null,
          color: editForm.color || null,
          public_event: editForm.booking_type === 'public',
          waitlist_mode: editForm.waitlist_mode,
          ...(confirmPropagate ? { confirm_propagate: true } : {}),
          ...(confirmDiscontinue ? { confirm_discontinue: true } : {}),
          ...(applyFuture ? { apply_to_future_events: true } : {}),
          ...(confirmCancelBookings ? { confirm_cancel_bookings: true } : {}),
        }),
      });
      await apiFetch(`/activity-types/${row.id}/eligible-professional-services`, {
        method: 'PUT',
        body: JSON.stringify({ professional_service_ids: editForm.booking_type === 'services' ? Array.from(editSelectedServices) : [] }),
      });
      setSaveConflict(null);
      setDiscontinueConflict(null);
      setApplyConflict(null);
      setEditingId(null);
      resetScheduleEditing();
      load();
    } catch (err: any) {
      if (err.status === 409 && err.body?.error === 'future_events_impacted') {
        setSaveConflict({ row, message: err.body.message ?? err.message });
      } else if (err.status === 409 && err.body?.error === 'booking_cancellation_required') {
        setApplyConflict({
          row, events: Number(err.body.impacted_events ?? 0), bookings: Number(err.body.cancelled_bookings ?? 0),
        });
      } else if (err.status === 409 && err.body?.error === 'activity_discontinue_confirmation_required') {
        setDiscontinueConflict({
          kind: 'save', row, events: Number(err.body.impacted_events ?? 0), booked: Number(err.body.booked_events ?? 0),
        });
      } else {
        setEditError(err.message ?? t('error_generic'));
      }
    } finally {
      setEditSaving(false);
    }
  }

  function confirmSaveConflict() {
    if (!saveConflict) return;
    handleSave(saveConflict.row, true);
  }

  // ─── Status toggle (#4063) ───────────────────────────────────────────────────
  // The expanded card's one Status control, in its top-right corner, in place of
  // the General section's Status dropdown (the Plans/Promotions pattern, #4016,
  // #4017). In Edit mode it sets the draft the card's Save sends, exactly as the
  // dropdown did. On the read-only card it persists at once through the same
  // `PUT /activity-types/:id` with a status-only body, so every rule that PUT
  // applies is unchanged — deactivating still answers #2324's
  // `activity_discontinue_confirmation_required` until the admin confirms in the
  // same dialog, and then resends with `confirm_discontinue: true`.
  async function handleStatusChange(row: ActivityType, next: ActivityType['status'], confirmDiscontinue = false) {
    if (editingId === row.id) { setEditForm((f) => ({ ...f, status: next })); return; }
    setStatusSavingId(row.id);
    try {
      await apiFetch(`/activity-types/${row.id}`, {
        method: 'PUT',
        body: JSON.stringify({ status: next, ...(confirmDiscontinue ? { confirm_discontinue: true } : {}) }),
      });
      setDiscontinueConflict(null);
      load();
    } catch (err: any) {
      if (err.status === 409 && err.body?.error === 'activity_discontinue_confirmation_required') {
        setDiscontinueConflict({
          kind: 'status', row, events: Number(err.body.impacted_events ?? 0), booked: Number(err.body.booked_events ?? 0),
        });
      } else {
        setDiscontinueConflict(null);
        toast(err.message ?? t('error_generic'));
      }
    } finally {
      setStatusSavingId(null);
    }
  }

  function renderStatusToggle(row: ActivityType) {
    const isEditing = editingId === row.id;
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
        <StatusToggle
          tone="theme"
          ariaLabel={t('label_status')}
          options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
          value={isEditing ? editForm.status : row.status}
          onChange={(next) => handleStatusChange(row, next as ActivityType['status'])}
          disabled={!canWrite || statusSavingId === row.id || (isEditing && editSaving)}
          title={!canWrite ? readOnlyTitle : undefined}
        />
      </div>
    );
  }

  // ─── Duplicate ───────────────────────────────────────────────────────────────

  async function handleDuplicate(row: ActivityType) {
    try {
      await apiFetch(`/activity-types/${row.id}/duplicate`, { method: 'POST' });
      load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Delete ──────────────────────────────────────────────────────────────────

  async function handleDelete(confirmDiscontinue = false) {
    if (!deleting) return;
    try {
      await apiFetch(`/activity-types/${deleting.id}`, {
        method: 'DELETE',
        ...(confirmDiscontinue ? { body: JSON.stringify({ confirm_discontinue: true }) } : {}),
      });
      setDeleting(null);
      setDiscontinueConflict(null);
      if (editingId === deleting.id) { setEditingId(null); resetScheduleEditing(); }
      setExpanded((prev) => { const s = new Set(prev); s.delete(deleting.id); return s; });
      load();
    } catch (err: any) {
      if (err.status === 409 && err.body?.error === 'activity_discontinue_confirmation_required') {
        setDiscontinueConflict({
          kind: 'delete', row: deleting, events: Number(err.body.impacted_events ?? 0), booked: Number(err.body.booked_events ?? 0),
        });
        setDeleting(null);
        return;
      }
      setDeleting(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Schedule rules ───────────────────────────────────────────────────────────

  function openAddRule(actId: number) {
    setEditingRuleId(null);
    setAddingRuleFor(actId);
    setAddRuleForm(emptyRuleForm);
    setAddRuleMembers([]);
    setRuleError(null);
  }

  function cancelAddRule() {
    setAddingRuleFor(null);
    setRuleError(null);
  }

  // #482: slot_warning/overlap_warning are non-blocking advisories the API
  // computes alongside the save (window doesn't divide evenly by the
  // activity's duration, or it overlaps another rule's space/trainer) —
  // surfaced as info toasts rather than blocking the save.
  // The overlap advisory is now a confirmation modal before the save (#2292).
  // #4228: occurrences a gym closure or special opening hours kept out are
  // reported by the API and only counted here.
  function showRuleWarnings(saved: { slot_warning?: string | null; skipped_occurrences?: unknown[] | null }) {
    if (saved.slot_warning) toast(saved.slot_warning, 'info');
    const skipped = saved.skipped_occurrences?.length ?? 0;
    if (skipped > 0) toast(ts('skipped_occurrences_notice', { count: skipped }), 'info');
  }

  async function saveAddRule(actId: number, confirmOverlaps = false) {
    if (addRuleForm.type === 'weekly' && addRuleForm.weekdays.length === 0) {
      setRuleError(ts('error_weekday_required'));
      return;
    }
    setRuleSaving(true); setRuleError(null);
    try {
      const saved = await apiFetch<{ slot_warning: string | null; overlap_warning: string | null; skipped_occurrences?: unknown[] }>(`/activity-types/${actId}/schedule-rules`, {
        method: 'POST',
        body: JSON.stringify({
          type: addRuleForm.type,
          start_date: addRuleForm.start_date,
          end_date: addRuleForm.end_date || null,
          ...(addRuleForm.type === 'weekly'
            ? { weekdays: addRuleForm.weekdays }
            : { weekday: addRuleForm.weekday !== '' ? parseInt(addRuleForm.weekday, 10) : null }),
          ordinal: addRuleForm.ordinal || null,
          start_time: addRuleForm.start_time,
          end_time: addRuleForm.end_time,
          member_ids: addRuleMembers.map((m) => m.id),
          ...(confirmOverlaps ? { confirm_overlaps: true } : {}),
        }),
      });
      setOverlapConflict(null);
      setAddingRuleFor(null);
      await fetchRules(actId);
      showRuleWarnings(saved);
    } catch (err: any) {
      if (err.status === 409 && err.body?.error === 'schedule_overlap') {
        setOverlapConflict({ actId, ruleId: null, conflicts: err.body.conflicts ?? [] });
      } else {
        setRuleError(err.message ?? t('error_generic'));
      }
    } finally {
      setRuleSaving(false);
    }
  }

  async function openEditRule(rule: ScheduleRule) {
    setAddingRuleFor(null);
    setEditingRuleId(rule.id);
    setEditRuleConflict(null);
    setEditRuleForm({
      type: rule.type,
      start_date: rule.start_date,
      end_date: rule.end_date ?? '',
      weekday: rule.weekday != null ? String(rule.weekday) : '',
      weekdays: rule.type === 'weekly' ? (rule.weekdays ?? []) : [],
      ordinal: rule.ordinal ?? '',
      start_time: rule.start_time,
      end_time: rule.end_time,
    });
    setRuleError(null);
    setEditRuleMembers([]);
    if (rule.member_ids.length > 0) {
      try {
        const members = await Promise.all(rule.member_ids.map((id) => apiFetch<MemberResult>(`/members/${id}`)));
        setEditRuleMembers(members);
      } catch {
        // Member lookup failing shouldn't block editing the rest of the rule.
      }
    }
  }

  function cancelEditRule() {
    overlapAcceptedRef.current = false;
    setEditingRuleId(null);
    setRuleError(null);
    setEditRuleConflict(null);
  }

  async function saveEditRule(actId: number, ruleId: number, confirmCancelBooked = false, confirmOverlaps = overlapAcceptedRef.current) {
    if (editRuleForm.type === 'weekly' && editRuleForm.weekdays.length === 0) {
      setRuleError(ts('error_weekday_required'));
      return;
    }
    setRuleSaving(true); setRuleError(null);
    try {
      const saved = await apiFetch<{ slot_warning: string | null; overlap_warning: string | null; skipped_occurrences?: unknown[] }>(`/activity-types/${actId}/schedule-rules/${ruleId}`, {
        method: 'PUT',
        body: JSON.stringify({
          type: editRuleForm.type,
          start_date: editRuleForm.start_date,
          end_date: editRuleForm.end_date || null,
          ...(editRuleForm.type === 'weekly'
            ? { weekdays: editRuleForm.weekdays }
            : { weekday: editRuleForm.weekday !== '' ? parseInt(editRuleForm.weekday, 10) : null }),
          ordinal: editRuleForm.ordinal || null,
          start_time: editRuleForm.start_time,
          end_time: editRuleForm.end_time,
          member_ids: editRuleMembers.map((m) => m.id),
          ...(confirmCancelBooked ? { confirm_cancel_booked: true } : {}),
          ...(confirmOverlaps ? { confirm_overlaps: true } : {}),
        }),
      });
      overlapAcceptedRef.current = false;
      setOverlapConflict(null);
      setEditingRuleId(null);
      setEditRuleConflict(null);
      await fetchRules(actId);
      showRuleWarnings(saved);
    } catch (err: any) {
      if (err.status === 409 && err.body?.error === 'schedule_overlap') {
        setOverlapConflict({ actId, ruleId, conflicts: err.body.conflicts ?? [] });
      } else if (err.status === 409 && err.body?.error === 'booked_occurrences_impacted') {
        setEditRuleConflict({ actId, ruleId, message: err.body.message ?? err.message });
      } else {
        setRuleError(err.message ?? t('error_generic'));
      }
    } finally {
      setRuleSaving(false);
    }
  }

  function acceptOverlap() {
    if (!overlapConflict) return;
    if (overlapConflict.ruleId == null) {
      saveAddRule(overlapConflict.actId, true);
    } else {
      overlapAcceptedRef.current = true;
      saveEditRule(overlapConflict.actId, overlapConflict.ruleId, false, true);
    }
  }

  function cancelOverlap() {
    overlapAcceptedRef.current = false;
    setOverlapConflict(null);
  }

  function confirmEditRuleConflict() {
    if (!editRuleConflict) return;
    saveEditRule(editRuleConflict.actId, editRuleConflict.ruleId, true);
  }

  async function deleteRule(actId: number, ruleId: number, confirmCancelBooked = false) {
    try {
      await apiFetch(`/activity-types/${actId}/schedule-rules/${ruleId}${confirmCancelBooked ? '?confirm_cancel_booked=true' : ''}`, { method: 'DELETE' });
      setDeleteRuleConflict(null);
      setRulesMap((prev) => {
        const rules = (prev.get(actId) ?? []).filter((r) => r.id !== ruleId);
        return new Map([...prev, [actId, rules]]);
      });
    } catch (err: any) {
      if (err.status === 409 && err.body?.error === 'booked_occurrences_impacted') {
        setDeleteRuleConflict({ actId, ruleId, message: err.body.message ?? err.message });
      } else {
        toast(err.message ?? t('error_generic'));
      }
    }
  }

  function confirmDeleteRuleConflict() {
    if (!deleteRuleConflict) return;
    deleteRule(deleteRuleConflict.actId, deleteRuleConflict.ruleId, true);
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────────

  function fmtDate(iso: string | null) {
    if (!iso) return '—';
    return formatGymDate(iso, gymFmt);
  }

  function fmtDateTime(iso: string | null) {
    if (!iso) return '—';
    return formatGymDateTime(iso, gymFmt);
  }

  function to24h(val: string): string {
    if (!val) return val;
    const m = val.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
    if (!m) return val.slice(0, 5);
    let hours = parseInt(m[1], 10);
    const mins = m[2];
    const period = m[3].toUpperCase();
    if (period === 'AM' && hours === 12) hours = 0;
    if (period === 'PM' && hours !== 12) hours += 12;
    return `${String(hours).padStart(2, '0')}:${mins}`;
  }

  function ruleLabel(rule: ScheduleRule) {
    const time = `${rule.start_time}–${rule.end_time}`;
    if (rule.type === 'one_off') return `${rule.start_date}  ${time}`;
    if (rule.type === 'weekly') {
      const days = (rule.weekdays ?? [])
        .slice()
        .sort((a, b) => a - b)
        .map((n) => tWeekday(String(n)))
        .join(', ');
      return `Every ${days || '—'}  ${time}  (until ${rule.end_date})`;
    }
    const day = tWeekday(String(rule.weekday));
    const ord = rule.ordinal ? rule.ordinal.charAt(0).toUpperCase() + rule.ordinal.slice(1) : '';
    return `${ord} ${day} of every month  ${time}  (until ${rule.end_date})`;
  }

  // ─── Schedule rule form ───────────────────────────────────────────────────────

  function renderRuleForm(
    form: RuleForm,
    setForm: (f: RuleForm) => void,
    saveLabel: string,
    onSave: () => void,
    onCancel: () => void,
    members: MemberResult[],
    setMembers: (m: MemberResult[]) => void,
    capacity: number,
  ) {
    return (
      <div style={{ background: cardBackgroundColor, border: `1px solid ${separatorColor}`, borderRadius: 8, padding: '14px 16px', marginBottom: 10, color: bodyTextColor }}>
        <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr 1fr', gap: 10, marginBottom: 10 }}>
          <div>
            <label style={inlineLabelStyle}>{ts('label_type')}</label>
            <select
              value={form.type}
              onChange={(e) => setForm({ ...form, type: e.target.value as ScheduleRule['type'], end_date: '', weekday: '', weekdays: [], ordinal: '' })}
              style={inlineSelectStyle}
            >
              {RULE_TYPES.map((rt) => (
                <option key={rt} value={rt}>{ts(`type_${rt}`)}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={inlineLabelStyle}>{form.type === 'one_off' ? ts('label_date') : ts('label_start_date')}</label>
            <input type="date" value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} style={inlineInputStyle} />
          </div>
          {form.type !== 'one_off' && (
            <div>
              <label style={inlineLabelStyle}>{ts('label_end_date')}</label>
              <input type="date" value={form.end_date} onChange={(e) => setForm({ ...form, end_date: e.target.value })} style={inlineInputStyle} />
            </div>
          )}
        </div>
        {form.type === 'weekly' && (
          <div style={{ marginBottom: 10 }}>
            <label style={inlineLabelStyle}>{ts('days_label')}</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {WEEKDAYS.map((w) => {
                const selected = form.weekdays.includes(w.value);
                return (
                  <button
                    key={w.value}
                    type="button"
                    onClick={() => {
                      const next = selected
                        ? form.weekdays.filter((d) => d !== w.value)
                        : [...form.weekdays, w.value].sort((a, b) => a - b);
                      setForm({ ...form, weekdays: next });
                    }}
                    style={{
                      padding: '5px 10px', borderRadius: 6, fontSize: 13, cursor: 'pointer',
                      ...(selected
                        ? { ...primaryActionColors, border: '1px solid var(--gd-primary-btn, #6c63ff)', fontWeight: 600 }
                        : { ...inputControlColors, borderRadius: 6, fontWeight: 400 }),
                    }}
                  >
                    {tWeekday(String(w.value))}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 10, marginBottom: 10 }}>
          {form.type === 'monthly' && (
            <div>
              <label style={inlineLabelStyle}>{ts('label_weekday')}</label>
              <select value={form.weekday} onChange={(e) => setForm({ ...form, weekday: e.target.value })} style={inlineSelectStyle}>
                <option value="">—</option>
                {WEEKDAYS.map((w) => <option key={w.value} value={w.value}>{tWeekday(String(w.value))}</option>)}
              </select>
            </div>
          )}
          {form.type === 'monthly' && (
            <div>
              <label style={inlineLabelStyle}>{ts('label_ordinal')}</label>
              <select value={form.ordinal} onChange={(e) => setForm({ ...form, ordinal: e.target.value })} style={inlineSelectStyle}>
                <option value="">—</option>
                {ORDINALS.map((o) => <option key={o} value={o}>{ts(`ordinal_${o}`)}</option>)}
              </select>
            </div>
          )}
          <div>
            <label style={inlineLabelStyle}>{ts('label_start_time')}</label>
            <input type="time" value={form.start_time} onChange={(e) => setForm({ ...form, start_time: to24h(e.target.value) })} style={inlineInputStyle} />
          </div>
          <div>
            <label style={inlineLabelStyle}>{ts('label_end_time')}</label>
            <input type="time" value={form.end_time} onChange={(e) => setForm({ ...form, end_time: to24h(e.target.value) })} style={inlineInputStyle} />
          </div>
        </div>
        <div style={{ marginBottom: 10 }}>
          <label style={inlineLabelStyle}>{ts('label_members')}</label>
          <MemberMultiSelect
            selected={members}
            onChange={setMembers}
            capacity={capacity}
            overCapacityLabel={(count, cap) => ts('members_over_capacity', { count, capacity: cap })}
          />
        </div>
        {ruleError && <p style={errorStyle}>{ruleError}</p>}
        <div style={inlineActionsRowStyle}>
          <button onClick={onCancel} style={secondaryBtnSmall}>{ts('cancel')}</button>
          <button onClick={onSave} disabled={ruleSaving} style={primaryBtnSmall()}>
            {ruleSaving ? ts('saving') : saveLabel}
          </button>
        </div>
      </div>
    );
  }

  // ─── Schedule section ─────────────────────────────────────────────────────────

  /**
   * #1029: the schedule reads until the Activity's own `⋮ → Edit` opens it, and
   * every control in it belongs to that mode — the app-wide rule that expanding
   * a card reads and the context menu writes (#797), applied to a section whose
   * rows persist through their own routes rather than the card's Save.
   *
   * `editing` is the one flag, so the two halves cannot disagree: outside the
   * mode the rules are values, with no `×` and no `+ Add schedule rule` at all
   * (absent rather than disabled, as a section's own actions already are —
   * #897/#957), and inside it a rule row *is* the affordance that opens the
   * existing inline editor, so there is no per-rule `Edit` button and no second
   * editing state to enter. Deletion keeps the route it always had, including
   * #482's booked-occurrence confirmation.
   */
  function renderScheduleSection(row: ActivityType, editing: boolean) {
    const rules = rulesMap.get(row.id) ?? [];
    const isLoadingRules = loadingRules.has(row.id) || detailCollectionState(rulesMap, row.id) === 'loading';
    const isAdding = editing && addingRuleFor === row.id;

    return (
      <>
        <SectionHeader title={t('section_schedule')} />
        {isLoadingRules ? (
          <p style={mutedTextStyle}>…</p>
        ) : rules.length === 0 && !isAdding ? (
          <p style={{ ...mutedTextStyle, fontStyle: 'italic', margin: '4px 0 10px' }}>{ts('no_rules')}</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
            {rules.map((rule) =>
              editing && editingRuleId === rule.id ? (
                <div key={rule.id}>
                  {renderRuleForm(
                    editRuleForm,
                    setEditRuleForm,
                    ts('update_rule'),
                    () => saveEditRule(row.id, rule.id),
                    cancelEditRule,
                    editRuleMembers,
                    setEditRuleMembers,
                    row.max_capacity,
                  )}
                </div>
              ) : (
                <div key={rule.id} style={ruleRowStyle}>
                  {editing ? (
                    // The row opens the rule's own editor — its accessible name
                    // is the rule it describes, so no extra label is invented.
                    <button type="button" onClick={() => openEditRule(rule)} style={ruleRowButtonStyle}>
                      {ruleLabel(rule)}
                    </button>
                  ) : (
                    <span style={{ flex: 1, color: bodyTextColor }}>{ruleLabel(rule)}</span>
                  )}
                  {editing && (
                    <button type="button" onClick={() => openEditRule(rule)} style={secondaryBtnSmall}>
                      {ts('edit_rule')}
                    </button>
                  )}
                  {editing && (
                    <button
                      type="button"
                      onClick={() => deleteRule(row.id, rule.id)}
                      aria-label={ts('delete_rule')}
                      title={ts('delete_rule')}
                      style={rowRemoveBtnStyle}
                    >✕</button>
                  )}
                </div>
              ),
            )}
          </div>
        )}
        {isAdding
          ? renderRuleForm(
              addRuleForm,
              setAddRuleForm,
              ts('save_rule'),
              () => saveAddRule(row.id),
              cancelAddRule,
              addRuleMembers,
              setAddRuleMembers,
              row.max_capacity,
            )
          : editing && editingRuleId == null && (
              <button type="button" onClick={() => openAddRule(row.id)} style={dashedAddBtnStyle}>
                + {ts('add_rule')}
              </button>
            )}
      </>
    );
  }

  // #2434: the image opens the shared viewer (full image, description, details).
  function openImage(row: ActivityType) {
    setImageFor(row);
    if (!eligibleServicesMap.has(row.id)) fetchEligibleServices(row.id);
  }
  function imageButton(row: ActivityType, child: React.ReactNode, style?: React.CSSProperties) {
    return (
      <button
        type="button"
        aria-label={t('image_open', { name: activityName(row) })}
        onClick={(e) => { e.stopPropagation(); openImage(row); }}
        style={{ border: 'none', background: 'none', padding: 0, cursor: 'zoom-in', display: 'block', ...style }}
      >
        {child}
      </button>
    );
  }

  // ─── Card header (Cards view, #1389) ─────────────────────────────────────────

  /** #4153: one card schedule entry in words (weekday, ordinal and times as stored). */
  function cardScheduleText(e: CardScheduleEntry): string {
    if (e.kind === 'weekly') return `${e.weekdays.map((d) => tWeekdayShort(String(d))).join(', ') || '—'} ${e.time}`;
    if (e.kind === 'monthly') {
      const ord = e.ordinal ? ts(`ordinal_${e.ordinal}`) : '';
      const day = e.weekday != null ? tWeekdayShort(String(e.weekday)) : '';
      return `${[ord, day].filter(Boolean).join(' ')} ${e.time}`;
    }
    return `${formatGymDateOnly(e.date, gymFmt)} ${e.time}`;
  }

  /**
   * #4153: Duration (the class itself, never its buffer) and a compact Schedule
   * summary, between the card's image and its title. No rule → no Schedule item.
   */
  function renderCardTimingRow(row: ActivityType) {
    const summary = cardScheduleSummary(rulesMap.get(row.id) ?? row.schedule_rules);
    const itemStyle: React.CSSProperties = { display: 'inline-flex', gap: 4, alignItems: 'center', minWidth: 0 };
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: 13, color: secondaryTextColor }}>
        <span style={itemStyle} title={t('card_duration_label')}>
          <ActivityMetaIcon name="clock" />{`${row.duration_minutes} min`}
        </span>
        {summary && (
          <span style={{ ...itemStyle, alignItems: 'flex-start' }} title={t('card_schedule_label')}>
            <span style={{ paddingTop: 2 }}><ActivityMetaIcon name="calendar" /></span>
            <span style={{ overflowWrap: 'anywhere' }}>
              {summary.entries.map(cardScheduleText).join(' · ')}
              {summary.more > 0 && ` ${t('card_schedule_more', { count: summary.more })}`}
            </span>
          </span>
        )}
      </div>
    );
  }

  // The closed card. The expanded and edit bodies below it are the list row's
  // own, so the two views cannot drift. The colour is the activity's saved
  // `color`, the field the Calendar paints its events with.
  function renderCardHeader(row: ActivityType, isExpanded: boolean, menuItems: ContextMenuItem[]) {
    const isEditing = editingId === row.id;
    const meta = [
      { icon: 'center' as const, label: row.default_center_name },
      { icon: 'trainer' as const, label: row.default_trainer_name },
      { icon: 'space' as const, label: toEventLocationType(row.location_type) === 'online' ? tCommon('location_online') : row.default_space_name },
    ].filter((m) => m.label);
    return (
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {row.image_url && (
          imageButton(row, <CardSquareImage src={row.image_url} alt={activityName(row)} version={row.modified_at} placeholder={null} />, { width: '100%' })
        )}
        <div style={{ padding: '12px 16px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {renderCardTimingRow(row)}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {!row.image_url && <MemberAvatar name={activityName(row)} imageUrl={row.image_url} stamp={row.modified_at} size={40} />}
            <div style={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: 16, overflowWrap: 'anywhere' }}>{activityName(row)}</div>
            <div onClick={(e) => e.stopPropagation()}>
              <ContextMenu items={menuItems} ariaLabel={`Actions for ${activityName(row)}`} />
            </div>
          </div>
          <div
            title={activityDescription(row) ?? undefined}
            style={{
              fontSize: 13, color: secondaryTextColor, display: '-webkit-box', WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical', overflow: 'hidden',
            }}
          >
            {activityDescription(row) || '—'}
          </div>
          {meta.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: 13, color: secondaryTextColor }}>
              {meta.map((m) => (
                <span key={m.icon} style={{ display: 'inline-flex', gap: 4, alignItems: 'center', minWidth: 0 }}>
                  <ActivityMetaIcon name={m.icon} />{m.label}
                </span>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <StatusBadge status={row.status} label={tStatus(row.status)} />
            {row.color && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, color: mutedTextColor }}>
                <span
                  aria-hidden
                  style={{ width: 12, height: 12, borderRadius: '50%', background: row.color, border: '1px solid rgba(0,0,0,0.15)' }}
                />
                {row.color.toUpperCase()}
              </span>
            )}
          </div>
        </div>
        {!isEditing && (
          <button
            type="button"
            aria-expanded={isExpanded}
            onClick={() => toggleExpand(row.id)}
            style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%',
              padding: '10px 16px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13,
              borderTop: `1px solid ${separatorColor}`, color: 'inherit',
            }}
          >
            <span>{isExpanded ? t('hide_all_attributes') : t('show_all_attributes')}</span>
            <span aria-hidden style={{ transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
          </button>
        )}
      </div>
    );
  }

  // ─── Row renderer ─────────────────────────────────────────────────────────────

  // ─── General fields (#3738) ───────────────────────────────────────────────────
  // One declaration (`ACTIVITY_GENERAL_FIELDS`), two cell renderers: the Edit
  // form's controls and the read-only view's values, in the same grid.

  /** #4152: a Total Reserved Time as the cell reads it (`—` while not computable). */
  function reservedText(total: number | null): string {
    return total == null ? '—' : `${total} min`;
  }

  function renderEditField(
    row: ActivityType,
    key: ActivityGeneralField,
    spec: ActivityGeneralFieldSpec,
    filteredSpaces: Space[],
    trainerOptions: { gym_membership_id: number; name: string; unavailable: boolean }[],
  ): React.ReactNode {
    const id = `activity-${row.id}-${key}`;
    const label = (
      <label htmlFor={id} style={inlineLabelStyle}>{t(spec.labelKey as any)}{spec.required ? ' *' : ''}</label>
    );
    switch (key) {
      case 'name':
        return <>{label}<MultilingualTextControl id={id} field="name" texts={editForm} textLocale={editTextLocale.name}
          onChange={(next) => setEditForm((f) => ({ ...f, name: next.name, description: next.description, tr: next.tr }))}
          labels={textLabels('name')} autoFocus inputStyle={inlineInputStyle} /></>;
      case 'description':
        return <>{label}<MultilingualTextControl id={id} field="description" texts={editForm} textLocale={editTextLocale.description}
          onChange={(next) => setEditForm((f) => ({ ...f, name: next.name, description: next.description, tr: next.tr }))}
          labels={textLabels('description')} rows={2} inputStyle={inlineInputStyle} /></>;
      case 'duration_minutes':
        return <>{label}<input id={id} type="number" min="1" step="1" value={editForm.duration_minutes} onChange={(e) => setEditForm({ ...editForm, duration_minutes: e.target.value })} style={inlineInputStyle} /></>;
      case 'buffer_minutes':
        return <>{label}<input id={id} type="number" min="0" step="1" value={editForm.buffer_minutes} onChange={(e) => setEditForm({ ...editForm, buffer_minutes: e.target.value })} style={inlineInputStyle} /></>;
      case 'total_reserved_minutes': {
        // #4152: derived from the two inputs above, updated as they change.
        return <>
          <span id={id} style={inlineLabelStyle}>{t(spec.labelKey as any)}</span>
          <div aria-labelledby={id} aria-live="polite" style={readOnlyValueStyle}>
            {reservedText(totalReservedMinutes(editForm.duration_minutes, editForm.buffer_minutes))}
          </div>
        </>;
      }
      case 'intensity_level':
        return <>{label}<IntensitySlider
          id={id}
          value={editForm.intensity_level}
          onChange={(next) => setEditForm({ ...editForm, intensity_level: next })}
          naLabel={t('intensity_na')}
          ariaLabel={t(spec.labelKey as any)}
        /></>;
      case 'color':
        return <>{label}<div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input id={id} type="color" value={editForm.color || '#3b82f6'} onChange={(e) => setEditForm({ ...editForm, color: e.target.value })} style={{ width: 36, height: 34, border: 'none', cursor: 'pointer', padding: 0 }} />
          {editForm.color && <button onClick={() => setEditForm({ ...editForm, color: '' })} style={{ fontSize: 12, color: mutedTextColor, background: 'none', border: 'none', cursor: 'pointer' }}>Clear</button>}
        </div></>;
      case 'default_center':
        return <>{label}<select id={id} value={editForm.default_center_id} disabled={editForm.location_type === 'online'} onChange={(e) => changeCenter(e.target.value)} style={inlineSelectStyle}>
          <option value="">—</option>
          {centers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></>;
      case 'location':
        return <>{label}<EventLocationRadios
          name={id}
          value={editForm.location_type}
          onChange={(loc) => setEditForm({
            ...editForm, location_type: loc,
            default_center_id: centerForLocation(loc, editForm.default_center_id),
            default_space_id: spaceForLocation(loc, editForm.default_space_id),
          })}
        /></>;
      case 'default_space':
        return <>{label}<select id={id} value={editForm.default_space_id} disabled={editForm.location_type === 'online'} onChange={(e) => setEditForm({ ...editForm, default_space_id: e.target.value })} style={inlineSelectStyle}>
          <option value="">—</option>
          {filteredSpaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
        </select></>;
      case 'default_trainer':
        return <>{label}<select id={id} value={editForm.default_trainer_membership_id} onChange={(e) => setEditForm({ ...editForm, default_trainer_membership_id: e.target.value })} style={inlineSelectStyle}>
          <option value="">—</option>
          {trainerOptions.map((tr) => (
            <option key={tr.gym_membership_id} value={tr.gym_membership_id} disabled={tr.unavailable}>{tr.name}</option>
          ))}
        </select></>;
    }
  }

  function renderReadOnlyField(row: ActivityType, key: ActivityGeneralField, spec: ActivityGeneralFieldSpec): React.ReactNode {
    let value: React.ReactNode;
    switch (key) {
      case 'name': value = activityName(row); break;
      case 'description': value = activityDescription(row) ?? '—'; break;
      case 'duration_minutes': value = `${row.duration_minutes} min`; break;
      case 'buffer_minutes': value = `${row.buffer_minutes ?? 0} min`; break;
      case 'total_reserved_minutes':
        value = reservedText(totalReservedMinutes(row.duration_minutes, row.buffer_minutes ?? 0));
        break;
      case 'intensity_level': value = intensityText(row.intensity_level, t('intensity_na')); break;
      case 'color':
        value = row.color ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span aria-hidden style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: row.color, border: '1px solid rgba(0,0,0,0.15)' }} />
            {row.color.toUpperCase()}
          </span>
        ) : '—';
        break;
      case 'default_center': value = row.default_center_name ?? '—'; break;
      case 'location': value = tCommon(eventLocationLabelKey(row.location_type)); break;
      case 'default_space': value = row.default_space_name ?? '—'; break;
      case 'default_trainer': value = row.default_trainer_name ?? '—'; break;
    }
    return (
      <>
        <span style={inlineLabelStyle}>{t(spec.labelKey as any)}</span>
        <div style={{ ...readOnlyValueStyle, whiteSpace: key === 'description' ? 'pre-wrap' : 'normal' }}>{value}</div>
      </>
    );
  }

  function renderRow(row: ActivityType) {
    const isExpanded = expanded.has(row.id);
    const isEditing = editingId === row.id;

    const menuItems: ContextMenuItem[] = [
      { kind: 'details' as const, label: t('details'), onClick: () => { setDetails(row); if (!eligibleServicesMap.has(row.id)) fetchEligibleServices(row.id); } },
      { kind: 'edit' as const, label: t('edit'), onClick: () => openEdit(row), disabled: !canWrite, title: readOnlyTitle },
      { label: t('duplicate'), onClick: () => handleDuplicate(row), disabled: !canWrite, title: readOnlyTitle },
      { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(row), danger: true, disabled: !canWrite, title: readOnlyTitle },
    ];

    const filteredSpaces = spaces.filter((s) =>
      editForm.default_center_id ? s.center_id === parseInt(editForm.default_center_id, 10) : true,
    );

    // #986 §3: the lookup offers every *active* staff member, and the trainer
    // this activity already holds is offered too — as a **disabled** option, so
    // an activity whose trainer has since left reads correctly instead of
    // appearing to have none. The value is preserved either way: the `PUT`
    // treats an unchanged id as not a new selection, and a save that never
    // touches this field never sends it.
    // #3738: with a Center chosen, only that Center's trainers are offered; the
    // stored trainer still reads (disabled) while it is the form's value.
    const offeredTrainers = editForm.default_center_id ? (centerTrainers ?? []) : trainers;
    const trainerOptions = [
      ...offeredTrainers.map((tr) => ({ gym_membership_id: tr.gym_membership_id, name: tr.name, unavailable: false })),
      ...(row.default_trainer_membership_id
        && String(row.default_trainer_membership_id) === editForm.default_trainer_membership_id
        && !offeredTrainers.some((tr) => tr.gym_membership_id === row.default_trainer_membership_id)
        ? [{
            gym_membership_id: row.default_trainer_membership_id,
            name: row.default_trainer_name ?? String(row.default_trainer_membership_id),
            unavailable: true,
          }]
        : []),
    ];

    return (
      <div key={row.id} id={`activity-card-${row.id}`} style={isEditing && view === 'cards' ? { ...cardStyle, gridColumn: '1 / -1' } : cardStyle}>
        {view === 'cards' ? renderCardHeader(row, isExpanded, menuItems) : (
        /* Collapsed header */
        <div className={LIST_GRID_ROW_CLASS} style={rowStyle} onClick={() => toggleExpand(row.id)}>
          <div className={CELL_CLASS.name} title={activityName(row)} style={{ fontWeight: 600, fontSize: 15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {row.image_url && (
              <span style={{ display: 'inline-flex', verticalAlign: 'middle', marginRight: 8 }}>
                {imageButton(row, <MemberAvatar name={activityName(row)} imageUrl={activityThumb(row.image_url)} stamp={row.modified_at} size={28} />)}
              </span>
            )}
            {activityName(row)}
          </div>
          <div className={CELL_CLASS.description} style={{ fontSize: 13, color: mutedTextColor, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={activityDescription(row) ?? undefined}>
            {activityDescription(row) ?? '—'}
          </div>
          <div className={CELL_CLASS.color} style={{ fontSize: 13, color: mutedTextColor, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
            {row.color ? (
              <>
                <span
                  aria-hidden
                  style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: row.color, border: '1px solid rgba(0,0,0,0.15)', flexShrink: 0 }}
                />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.color.toUpperCase()}</span>
              </>
            ) : (
              '—'
            )}
          </div>
          <div className={CELL_CLASS.created_by} style={{ fontSize: 13, color: mutedTextColor, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {row.created_by ?? '—'}
          </div>
          <div className={CELL_CLASS.created_at} style={{ fontSize: 13, color: mutedTextColor }}>
            {fmtDate(row.created_at)}
          </div>
          <div className={CELL_CLASS.status}>
            <StatusBadge status={row.status} label={tStatus(row.status)} />
          </div>
          <div className={CELL_CLASS.default_center} style={{ fontSize: 13, color: mutedTextColor, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {row.default_center_name ?? '—'}
          </div>
          <div className={CELL_CLASS.default_trainer} style={{ fontSize: 13, color: mutedTextColor, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {row.default_trainer_name ?? '—'}
          </div>
          <span className={CELL_CLASS.expand} style={{ fontSize: 14, color: mutedTextColor, transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
          <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu items={menuItems} ariaLabel={`Actions for ${activityName(row)}`} />
          </div>
        </div>
        )}

        {/* Inline edit form */}
        {isEditing && (
          <div style={{ padding: '16px 20px', borderTop: `1px solid ${separatorColor}` }}>
            {renderStatusToggle(row)}
            <SectionHeader title={t('section_general')} />
            <ActivityGeneralLayout renderField={(key, spec) => renderEditField(row, key, spec, filteredSpaces, trainerOptions)} />

            <SectionHeader title={t('section_media')} />
            <div style={{ marginBottom: 12 }}>
              <ActivityImageField
                target={{
                  kind: 'immediate',
                  activityId: row.id,
                  imageUrl: row.image_url,
                  stamp: row.modified_at,
                  onChanged: applyImageChange,
                  retry: imageRetry?.activityId === row.id ? imageRetry : null,
                  onRetryConsumed: () => setImageRetry(null),
                }}
                disabled={!canWrite}
                disabledTitle={readOnlyTitle}
                label={(key) => t(key as any)}
              />
            </div>

            <SectionHeader title={t('section_booking_access')} />
            <div role="radiogroup" style={{ marginBottom: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {(['public', 'services', 'private'] as const).map((bt) => (
                <label key={bt} style={{ ...formCheckboxLabelStyle, color: bodyTextColor }}>
                  <input
                    type="radio"
                    name={`booking-type-${row.id}`}
                    checked={editForm.booking_type === bt}
                    onChange={() => setEditForm({ ...editForm, booking_type: bt, public_event: bt === 'public' })}
                    style={choiceInputStyle}
                  />
                  {bt === 'public' ? t('label_public_event') : t(`booking_type_${bt}` as any)}
                </label>
              ))}
              <p style={formHelpTextStyle}>
                {editForm.booking_type === 'public' ? t('public_event_hint_public') : t(`booking_type_hint_${editForm.booking_type}` as any)}
              </p>
            </div>
            {editForm.booking_type !== 'services' && (
              <div style={{ marginBottom: 10 }}>
                <label style={inlineLabelStyle}>{t('label_capacity')} *</label>
                <input type="number" min="1" step="1" value={editForm.max_capacity} onChange={(e) => setEditForm({ ...editForm, max_capacity: e.target.value })} style={inlineInputStyle} />
              </div>
            )}
            <div style={{ marginBottom: 10 }}>
              <label style={inlineLabelStyle}>{t('label_waitlist_mode')}</label>
              <select
                value={editForm.waitlist_mode}
                onChange={(e) => setEditForm({ ...editForm, waitlist_mode: e.target.value as ActivityType['waitlist_mode'] })}
                style={waitlistSelectStyle}
              >
                {WAITLIST_MODES.map((m) => <option key={m} value={m}>{t(`waitlist_mode_${m}` as any)}</option>)}
              </select>
              <p style={formHelpTextStyle}>
                {t(`waitlist_mode_hint_${editForm.waitlist_mode}` as any)}
              </p>
            </div>
            {editForm.booking_type === 'services' && (
              <div style={{ marginBottom: 12 }}>
                <label style={inlineLabelStyle}>{t('label_eligible_services')}</label>
                {selectableServices(row.id).length === 0 ? (
                  <p style={{ ...mutedTextStyle, margin: '4px 0' }}>{t('no_professional_services')}</p>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    {selectableServices(row.id).map((p) => (
                      <label key={p.id} style={{ ...formCheckboxLabelStyle, gap: 6, color: p.status === 'active' ? bodyTextColor : mutedTextColor, cursor: p.status === 'active' ? 'pointer' : 'not-allowed' }}>
                        <input
                          type="checkbox"
                          checked={editSelectedServices.has(p.id)}
                          // #986's rule: a stored service the gym has since switched off
                          // still reads correctly, and is kept (not re-validated) by the
                          // save — but cannot be newly chosen.
                          disabled={p.status !== 'active'}
                          onChange={(e) => {
                            const next = new Set(editSelectedServices);
                            if (e.target.checked) next.add(p.id); else next.delete(p.id);
                            setEditSelectedServices(next);
                          }}
                          style={choiceInputStyle}
                        />
                        {svcLabel(p)}{p.status !== 'active' ? ` (${tStatus('inactive')})` : ''}
                      </label>
                    ))}
                  </div>
                )}
                <p style={formHelpTextStyle}>{t('eligible_services_hint')}</p>
              </div>
            )}

            {editError && <p style={errorStyle}>{editError}</p>}
            <div style={{ ...inlineActionsRowStyle, marginBottom: 16 }}>
              <button onClick={cancelEdit} style={secondaryBtnSmall}>{t('cancel')}</button>
              <button onClick={() => handleSave(row)} disabled={editSaving} style={primaryBtnSmall()}>
                {editSaving ? t('saving') : t('save_changes')}
              </button>
              <button onClick={() => handleSave(row, false, false, true)} disabled={editSaving} style={secondaryBtnSmall}>
                {t('apply_to_future_events')}
              </button>
            </div>

            {renderScheduleSection(row, true)}
          </div>
        )}

        {/* Read-only expanded view */}
        {isExpanded && !isEditing && (
          <div style={{ padding: '16px 20px', borderTop: `1px solid ${separatorColor}` }}>
            {renderStatusToggle(row)}
            <SectionHeader title={t('section_general')} />
            <ActivityGeneralLayout renderField={(key, spec) => renderReadOnlyField(row, key, spec)} />

            <SectionHeader title={t('section_media')} />
            <div style={{ marginBottom: 8 }}>
              <MemberImagePreview src={memberImagePreviewSrc(row.image_url, row.modified_at)} emptyLabel={t('image_none')} />
            </div>

            <SectionHeader title={t('section_booking_access')} />
            <DetailRow label={t('label_public_event')} value={bookingAccessText(row)} />
            {/* #3738: Capacity sits where the form edits it — Booking access, unless the
                activity books through Professional Services. */}
            {bookingAccessLabelKey(!!row.public_event, eligibleServicesMap.get(row.id)) !== 'public_event_no'
              && <DetailRow label={t('label_capacity')} value={String(row.max_capacity)} />}
            <DetailRow label={t('label_waitlist_mode')} value={t(`waitlist_mode_${row.waitlist_mode}` as any)} />
            {!row.public_event && (
              <div style={{ margin: '4px 0 10px' }}>
                <span style={{ ...inlineLabelStyle, marginBottom: 6, display: 'block' }}>{t('label_eligible_services')}</span>
                {detailCollectionState(eligibleServicesMap, row.id) === 'loading' ? (
                  <p style={{ ...mutedTextStyle, margin: 0 }}>…</p>
                ) : detailCollectionState(eligibleServicesMap, row.id) === 'empty' ? (
                  <p style={{ ...mutedTextStyle, fontStyle: 'italic', margin: 0 }}>{t('no_eligible_services')}</p>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {(eligibleServicesMap.get(row.id) ?? []).map((p) => (
                      <span key={p.id} style={serviceChipStyle}>{svcLabel(p)}</span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {renderScheduleSection(row, false)}
          </div>
        )}
      </div>
    );
  }

  // ─── Inline new row ───────────────────────────────────────────────────────────

  function renderInlineNewRow() {
    if (!inlineNew) return null;
    return (
      <div style={cardStyle}>
        <div style={{ padding: '14px 20px' }}>
          {/* #4554: Name keeps a bounded width so Duration, Buffer Time and Total
              Reserved Time sit right beside it on one line; the row wraps on a
              narrow screen instead of clipping or scrolling sideways. */}
          <div style={newRowLineStyle}>
            <div style={newNameCellStyle}>
              <label style={inlineLabelStyle}>{t('label_name')} *</label>
              <MultilingualTextControl
                id="activity-new-name"
                field="name"
                inputRef={newNameRef}
                texts={inlineNew}
                textLocale={newTextLocale}
                onChange={(next) => setInlineNew((n) => n && { ...n, name: next.name, description: next.description, tr: next.tr })}
                labels={textLabels('name')}
                inputStyle={inlineInputStyle}
              />
            </div>
            <div style={newNarrowCellStyle}>
              <label style={inlineLabelStyle}>{t('label_duration')} *</label>
              <input type="number" min="1" step="1" value={inlineNew.duration_minutes} onChange={(e) => setInlineNew({ ...inlineNew, duration_minutes: e.target.value })} style={inlineInputStyle} />
            </div>
            <div style={newNarrowCellStyle}>
              <label style={inlineLabelStyle}>{t('label_buffer_time')}</label>
              <input type="number" min="0" step="1" value={inlineNew.buffer_minutes} onChange={(e) => setInlineNew({ ...inlineNew, buffer_minutes: e.target.value })} style={inlineInputStyle} />
            </div>
            <div style={newNarrowCellStyle}>
              <span style={inlineLabelStyle}>{t('label_total_reserved_time')}</span>
              <div aria-live="polite" style={readOnlyValueStyle}>
                {reservedText(totalReservedMinutes(inlineNew.duration_minutes, inlineNew.buffer_minutes))}
              </div>
            </div>
          </div>
          <div style={newRowLineStyle}>
            <div style={newNarrowCellStyle}>
              <label style={inlineLabelStyle}>{t('label_capacity')} *</label>
              <input type="number" min="1" step="1" value={inlineNew.max_capacity} onChange={(e) => setInlineNew({ ...inlineNew, max_capacity: e.target.value })} style={inlineInputStyle} />
            </div>
            <div>
              <label style={inlineLabelStyle}>{t('label_location')}</label>
              <EventLocationRadios
                name="activity-new-location"
                value={inlineNew.location_type}
                onChange={(loc) => setInlineNew({ ...inlineNew, location_type: loc })}
              />
            </div>
            <div>
              <label style={inlineLabelStyle}>{t('label_color')}</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="color"
                  value={inlineNew.color || '#3b82f6'}
                  onChange={(e) => setInlineNew({ ...inlineNew, color: e.target.value })}
                  style={{ width: 36, height: 34, border: 'none', cursor: 'pointer', padding: 0 }}
                />
                {inlineNew.color && (
                  <button onClick={() => setInlineNew({ ...inlineNew, color: '' })} style={{ fontSize: 12, color: mutedTextColor, background: 'none', border: 'none', cursor: 'pointer' }}>
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>
          <div style={{ margin: '12px 0' }}>
            <label style={inlineLabelStyle}>{t('label_image')}</label>
            <ActivityImageField
              target={{ kind: 'staged', file: inlineNew.image, onFile: (image) => setInlineNew({ ...inlineNew, image }) }}
              label={(key) => t(key as any)}
            />
          </div>
          {inlineNew.error && <p style={errorStyle}>{inlineNew.error}</p>}
          <div style={inlineActionsRowStyle}>
            <button onClick={() => setInlineNew(null)} style={secondaryBtnSmall}>{t('cancel')}</button>
            <button onClick={saveInlineNew} disabled={inlineNew.saving} style={primaryBtnSmall()}>
              {inlineNew.saving ? t('saving') : t('save_changes')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const needle = search.trim().toLowerCase();
  const visibleRows = rows.filter((r) =>
    matchesActivityStatusFilter(r.status, statusFilter)
    && (!centerFilter || String(r.default_center_id) === centerFilter)
    && (!spaceFilter || String(r.default_space_id) === spaceFilter)
    && (!trainerFilter || String(r.default_trainer_membership_id) === trainerFilter)
    && (!needle || [r.name, r.description, ...Object.values(r.translations ?? {}).flatMap((v) => [v?.name, v?.description])].some((x) => (x ?? '').toLowerCase().includes(needle))));

  const filterSpaces = centerFilter ? spaces.filter((sp) => String(sp.center_id) === centerFilter) : spaces;
  const anyFilter = !!(statusFilter || centerFilter || spaceFilter || trainerFilter);

  if (gymLoading || !canRead) return null;

  return (
    <div>
      <CalendarSectionTabs active="activities" />
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h1 style={{ margin: 0 }}>{t('title')}</h1>
          <p style={{ margin: '4px 0 0', color: mutedTextColor, fontSize: 14 }}>{t('subtitle')}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button onClick={openInlineNew} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)} disabled={!canWrite || inlineNew !== null}>{t('add')}</button>
        </div>
      </div>

      {/* Summary — gym-wide, so it ignores the search and filters below */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 16 }}>
        {[
          { label: t('summary_total'), value: rows.length, color: undefined },
          { label: t('summary_active'), value: rows.filter((r) => r.status === 'active').length, color: '#16a34a' },
          { label: t('summary_centers'), value: new Set(rows.map((r) => r.default_center_id).filter((c) => c != null)).size, color: undefined },
        ].map((c) => (
          <div key={c.label} style={{ ...cardSurfaceStyle, padding: '12px 16px' }}>
            <div style={{ fontSize: 13, color: mutedTextColor }}>{c.label}</div>
            <div style={{ fontSize: 26, fontWeight: 700, color: c.color }}>{c.value}</div>
          </div>
        ))}
      </div>

      <FilterBar style={{ justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
          <FilterField label={t('search')} htmlFor="activity-search">
            <input
              id="activity-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('search_placeholder')}
              style={filterControlStyle}
            />
          </FilterField>
          <StatusFilter value={statusFilter} onChange={setStatusFilter} options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))} allLabel={tStatus('all')} />
          <FilterField label={t('filter_center')} htmlFor="activity-center-filter">
            <select id="activity-center-filter" value={centerFilter} style={filterControlStyle}
              onChange={(e) => {
                const v = e.target.value; setCenterFilter(v);
                if (v && spaceFilter && !spaces.some((sp) => String(sp.id) === spaceFilter && String(sp.center_id) === v)) setSpaceFilter('');
              }}>
              <option value="">{t('filter_all_centers')}</option>
              {centers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </FilterField>
          <FilterField label={t('filter_space')} htmlFor="activity-space-filter">
            <select id="activity-space-filter" value={spaceFilter} onChange={(e) => setSpaceFilter(e.target.value)} style={filterControlStyle}>
              <option value="">{t('filter_all_spaces')}</option>
              {filterSpaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
            </select>
          </FilterField>
          <FilterField label={t('filter_trainer')} htmlFor="activity-trainer-filter">
            <select id="activity-trainer-filter" value={trainerFilter} onChange={(e) => setTrainerFilter(e.target.value)} style={filterControlStyle}>
              <option value="">{t('filter_all_trainers')}</option>
              {trainers.map((tr) => <option key={tr.gym_membership_id} value={tr.gym_membership_id}>{tr.name}</option>)}
            </select>
          </FilterField>
          {anyFilter && (
            <button type="button" style={secondaryBtnSmall} onClick={() => { setStatusFilter(''); setCenterFilter(''); setSpaceFilter(''); setTrainerFilter(''); }}>{t('filter_clear')}</button>
          )}
        </div>
        <ExerciseViewToggle value={view} onChange={setView} />
      </FilterBar>

      {loading ? (
        <p style={{ color: mutedTextColor }}>{t('loading')}</p>
      ) : rows.length === 0 && !inlineNew ? (
        <>
          {renderInlineNewRow()}
          <p style={{ color: mutedTextColor }}>{t('empty')}</p>
        </>
      ) : view === 'cards' ? (
        <>
          {renderInlineNewRow()}
          {visibleRows.length === 0 ? (
            <p style={{ color: mutedTextColor }}>{t('empty_filtered')}</p>
          ) : (
            <CardGrid>{visibleRows.map(renderRow)}</CardGrid>
          )}
        </>
      ) : (
        /* The header band and the cards share LIST_GRID_COLUMNS and scroll
           together, so they cannot fall out of line, and a narrow viewport
           scrolls the list instead of the page (#1011). */
        <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
          <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
            {/* Column headers */}
            <div className={LIST_GRID_ROW_CLASS} style={colHeaderStyle}>
              {LIST_COLUMNS.map((col) => (
                <div key={col.key} className={CELL_CLASS[col.key]}>
                  {col.labelKey ? t(col.labelKey) : null}
                </div>
              ))}
            </div>

            {/* Inline new row */}
            {renderInlineNewRow()}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {visibleRows.map(renderRow)}
            </div>
          </div>
        </div>
      )}

      {/* Details modal */}
      <CrudModal
        open={details !== null}
        title={details ? activityName(details) : ''}
        error={null}
        saving={false}
        hideSave
        cancelLabel={t('cancel')}
        saveLabel=""
        extraFooter={<ViewAuditLogButton entityType="activity_type" entityId={details?.id} onNavigate={() => setDetails(null)} />}
        onCancel={() => setDetails(null)}
        onSave={() => setDetails(null)}
      >
        {details && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={detailSectionLabelStyle}>{t('section_general')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <ModalDetail label={t('label_duration')} value={`${details.duration_minutes} min`} />
              <ModalDetail label={t('label_buffer_time')} value={`${details.buffer_minutes ?? 0} min`} />
              <ModalDetail label={t('label_total_reserved_time')} value={reservedText(totalReservedMinutes(details.duration_minutes, details.buffer_minutes ?? 0))} />
              <ModalDetail label={t('label_capacity')} value={String(details.max_capacity)} />
              <ModalDetail label={t('label_intensity')} value={intensityText(details.intensity_level, t('intensity_na'))} />
              <div>
                <span style={detailLabelStyle}>{t('label_status')}</span>
                <div style={{ marginTop: 4 }}>
                  <StatusBadge status={details.status} label={tStatus(details.status)} />
                </div>
              </div>
              <ModalDetail label={t('label_default_center')} value={details.default_center_name ?? '—'} />
              <ModalDetail label={t('label_location')} value={tCommon(eventLocationLabelKey(details.location_type))} />
              <ModalDetail label={t('label_default_space')} value={details.default_space_name ?? '—'} />
              <ModalDetail label={t('label_default_trainer')} value={details.default_trainer_name ?? '—'} />
            </div>
            {activityDescription(details) && (
              <>
                <div style={detailSectionLabelStyle}>{t('label_description')}</div>
                <p style={{ margin: 0, fontSize: 14, whiteSpace: 'pre-wrap', color: bodyTextColor, fontFamily: 'var(--gd-font-body, inherit)' }}>{activityDescription(details)}</p>
              </>
            )}
            <hr style={detailSeparatorStyle} />
            <div style={detailSectionLabelStyle}>{t('section_schedule')}</div>
            {(rulesMap.get(details.id) ?? []).length === 0 ? (
              <p style={{ ...mutedTextStyle, fontStyle: 'italic', margin: 0 }}>{ts('no_rules')}</p>
            ) : (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: bodyTextColor }}>
                {(rulesMap.get(details.id) ?? []).map((r) => <li key={r.id}>{ruleLabel(r)}</li>)}
              </ul>
            )}
            <hr style={detailSeparatorStyle} />
            <div style={detailSectionLabelStyle}>{t('section_booking_access')}</div>
            <ModalDetail label={t('label_public_event')} value={bookingAccessText(details)} />
            <ModalDetail label={t('label_waitlist_mode')} value={t(`waitlist_mode_${details.waitlist_mode}` as any)} />
            {!details.public_event && (
              <div>
                <span style={detailLabelStyle}>{t('label_eligible_services')}</span>
                <div style={{ marginTop: 4 }}>
                  {(eligibleServicesMap.get(details.id) ?? []).length === 0 ? (
                    <p style={{ ...mutedTextStyle, fontStyle: 'italic', margin: 0 }}>{t('no_eligible_services')}</p>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {(eligibleServicesMap.get(details.id) ?? []).map((p) => (
                        <span key={p.id} style={serviceChipStyle}>{svcLabel(p)}</span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
            <hr style={detailSeparatorStyle} />
            <div style={detailSectionLabelStyle}>{t('section_metadata')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <ModalDetail label={t('meta_created_by')} value={details.created_by ?? '—'} />
              <ModalDetail label={t('meta_created_at')} value={fmtDate(details.created_at)} />
              <ModalDetail label={t('meta_modified_by')} value={details.modified_by ?? '—'} />
              <ModalDetail label={t('meta_modified_at')} value={fmtDateTime(details.modified_at)} />
              <ModalDetail label={t('meta_deleted_by')} value={details.deleted_by ?? '—'} />
              <ModalDetail label={t('meta_deleted_at')} value={fmtDateTime(details.deleted_at)} />
            </div>
          </div>
        )}
      </CrudModal>

      {/* Delete confirm */}
      <ConfirmDialog
        open={deleting !== null}
        message={t('confirm_delete')}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={() => handleDelete()}
        onCancel={() => setDeleting(null)}
      />

      {/* #2292: overlap confirmation — schedule rule create/edit */}
      <ConfirmDialog
        open={overlapConflict !== null}
        message={ts('overlap_intro')}
        details={overlapConflict && (
          <div>
            {overlapConflict.conflicts.map((c) => (
              <div key={c.activity_type_id} style={{ marginBottom: 10 }}>
                <div style={{ fontWeight: 600 }}>{ts('overlap_activity', { name: c.activity_type_name })}</div>
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {c.trainer != null && <li><strong>{ts('overlap_trainer')}:</strong> {c.trainer}</li>}
                  {c.space != null && <li><strong>{ts('overlap_space')}:</strong> {c.space}</li>}
                </ul>
              </div>
            ))}
            <p style={{ margin: '12px 0 0', fontSize: 13, lineHeight: 1.5 }}>{ts('overlap_explanation')}</p>
          </div>
        )}
        confirmLabel={ts('overlap_accept')}
        cancelLabel={ts('cancel')}
        onConfirm={acceptOverlap}
        onCancel={cancelOverlap}
        busy={ruleSaving}
      />

      {/* #482: booked-occurrence impact confirm — schedule rule edit */}
      <ConfirmDialog
        open={editRuleConflict !== null}
        message={editRuleConflict?.message ?? ''}
        confirmLabel={ts('confirm_cancel_booked')}
        cancelLabel={ts('cancel')}
        onConfirm={confirmEditRuleConflict}
        onCancel={() => setEditRuleConflict(null)}
        busy={ruleSaving}
      />

      {imageFor && (() => {
        const services = eligibleServicesMap.get(imageFor.id) ?? [];
        const info = [
          { icon: 'capacity' as const, label: t('label_capacity'), value: imageFor.max_capacity ? String(imageFor.max_capacity) : '' },
          { icon: 'service' as const, label: t('viewer_professional_services'), value: services.map((p) => p.name).join(', ') },
          { icon: 'trainer' as const, label: t('label_default_trainer'), value: imageFor.default_trainer_name ?? '' },
          { icon: 'space' as const, label: t('label_default_space'), value: imageFor.default_space_name ?? '' },
        ].filter((i) => i.value);
        return (
          <ActivityImageModal
            name={activityName(imageFor)}
            imageUrl={imageFor.image_url}
            version={imageFor.modified_at}
            onClose={() => setImageFor(null)}
            closeLabel={t('close')}
            noImageLabel={t('image_none')}
          >
            {activityDescription(imageFor) && (
              <p style={{ margin: '0 0 16px', fontSize: 14, whiteSpace: 'pre-wrap' }}>{activityDescription(imageFor)}</p>
            )}
            {info.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14 }}>
                {info.map((i) => (
                  <div key={i.icon} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <ActivityMetaIcon name={i.icon} size={16} />
                    <span style={{ color: mutedTextColor }}>{i.label}:</span>
                    <span>{i.value}</span>
                  </div>
                ))}
              </div>
            )}
          </ActivityImageModal>
        );
      })()}

      {/* #482: booked-occurrence impact confirm — schedule rule delete */}
      <ConfirmDialog
        open={deleteRuleConflict !== null}
        message={deleteRuleConflict?.message ?? ''}
        confirmLabel={ts('confirm_cancel_booked')}
        cancelLabel={ts('cancel')}
        onConfirm={confirmDeleteRuleConflict}
        onCancel={() => setDeleteRuleConflict(null)}
      />

      {/* #2324: discontinuing an Activity (inactive / deleted) */}
      <ConfirmDialog
        open={discontinueConflict !== null}
        message={discontinueConflict
          ? t('confirm_discontinue', { events: discontinueConflict.events, booked: discontinueConflict.booked })
          : ''}
        confirmLabel={t('confirm_discontinue_accept')}
        cancelLabel={t('cancel')}
        onConfirm={() => {
          if (!discontinueConflict) return;
          if (discontinueConflict.kind === 'save') handleSave(discontinueConflict.row, false, true);
          else if (discontinueConflict.kind === 'status') handleStatusChange(discontinueConflict.row, 'inactive', true);
          else { setDeleting(discontinueConflict.row); handleDelete(true); }
        }}
        onCancel={() => setDiscontinueConflict(null)}
        busy={editSaving || statusSavingId !== null}
      />

      {/* #3085: applying the Activity to its future events would cancel bookings */}
      <ConfirmDialog
        open={applyConflict !== null}
        message={applyConflict
          ? t('confirm_apply_future', { events: applyConflict.events, bookings: applyConflict.bookings })
          : ''}
        confirmLabel={t('confirm_discontinue_accept')}
        cancelLabel={t('cancel')}
        onConfirm={() => { if (applyConflict) handleSave(applyConflict.row, false, false, true, true); }}
        onCancel={() => setApplyConflict(null)}
        busy={editSaving}
      />

      {/* #503 stage 3: propagating an edited default field to future calendar_events */}
      <ConfirmDialog
        open={saveConflict !== null}
        message={saveConflict?.message ?? ''}
        confirmLabel={t('confirm_propagate')}
        cancelLabel={t('cancel')}
        onConfirm={confirmSaveConflict}
        onCancel={() => setSaveConflict(null)}
        busy={editSaving}
      />
    </div>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

interface OverlapConflictItem {
  activity_type_id: number;
  activity_type_name: string;
  trainer: string | null;
  space: string | null;
}

function SectionHeader({ title }: { title: string }) {
  return (
    <div style={{ borderBottom: `1px solid ${separatorColor}`, margin: '16px 0 8px', paddingBottom: 4 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{title}</span>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', gap: 8, padding: '3px 0', fontSize: 13 }}>
      <span style={{ width: 160, flexShrink: 0, color: secondaryTextColor }}>{label}</span>
      <span style={{ color: bodyTextColor, flex: 1 }}>{value}</span>
    </div>
  );
}

function ModalDetail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span style={detailLabelStyle}>{label}</span>
      <p style={{ margin: '2px 0 0', fontSize: 14, color: bodyTextColor }}>{value}</p>
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const cardStyle: React.CSSProperties = { ...cardSurfaceStyle, overflow: 'hidden' };

const rowStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', gap: LIST_COLUMN_GAP, padding: `12px ${ROW_PADDING_X}px`,
  cursor: 'pointer', userSelect: 'none',
};

const colHeaderStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', padding: `6px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP,
  fontSize: 12, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.04em',
  marginBottom: 4,
};

/** A schedule rule's own row — one line per rule, its action at the far right. */
const ruleRowStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px',
  background: cardBackgroundColor, border: `1px solid ${separatorColor}`, borderRadius: 6, fontSize: 13,
  color: bodyTextColor,
};

/**
 * #1029: in Edit mode the row itself opens the rule's editor, so it is a real
 * button for the keyboard — borderless and inheriting the row's own type, since
 * it reveals what is already on the card rather than reading as a second action
 * beside the `✕` (the `cardExpandToggleStyle` reasoning, one row over).
 */
const ruleRowButtonStyle: React.CSSProperties = {
  flex: 1, textAlign: 'left', background: 'none', border: 'none', padding: 0,
  font: 'inherit', color: bodyTextColor, cursor: 'pointer',
};

// #4357: the form's own label and control box (Global Style → Text / Inputs),
// never a fixed grey or `#fff` / `#ccc` box.
const inlineLabelStyle: React.CSSProperties = formFieldLabelStyle;
const inlineInputStyle: React.CSSProperties = formControlStyle;
// #4554: the "+ New Activity" row's lines. Name is bounded (it used to take
// every spare pixel as a `1fr` column, pushing the time fields to the far
// right edge); the time cells (and Capacity, below) keep a fixed width and the line wraps when the
// screen is too narrow for all of them.
const newRowLineStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12, marginBottom: 10 };
const newNameCellStyle: React.CSSProperties = { flex: '0 1 320px', minWidth: 200, maxWidth: '100%' };
const newNarrowCellStyle: React.CSSProperties = { flex: '0 0 130px', minWidth: 0 };
const inlineSelectStyle: React.CSSProperties = formControlStyle;

/**
 * #4357: the Waitlist dropdown is as wide as its options, capped so a long
 * option stays usable and never wider than the card on a phone.
 */
const waitlistSelectStyle: React.CSSProperties = {
  ...formControlStyle,
  width: 'auto',
  maxWidth: 'min(100%, 360px)',
};

/** #4357: a read-only General value in the box its input occupies (#929). */
const readOnlyValueStyle: React.CSSProperties = { ...formValueStyle, whiteSpace: 'normal' };

/** #4357: an empty or loading sentence, in the Theme's muted text colour. */
const mutedTextStyle: React.CSSProperties = { fontSize: 13, color: mutedTextColor };

/** #4357: an eligible Professional Service, read-only. */
const serviceChipStyle: React.CSSProperties = {
  background: cardBackgroundColor, color: bodyTextColor, border: `1px solid ${separatorColor}`,
  borderRadius: 4, padding: '3px 8px', fontSize: 13,
};

/** #4357: a radio or checkbox takes the Theme's primary button colour, as the Intensity slider does. */
const choiceInputStyle: React.CSSProperties = {
  width: 15, height: 15, accentColor: primaryActionColors.background as string,
};

const detailSeparatorStyle: React.CSSProperties = {
  margin: '4px 0', border: 'none', borderTop: `1px solid ${separatorColor}`,
};

const detailLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.04em',
};

const detailSectionLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.06em',
};

const errorStyle: React.CSSProperties = {
  margin: '8px 0 0', fontSize: 13, color: errorTextColor,
};
