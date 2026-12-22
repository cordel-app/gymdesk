'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor,
  useSensor, useSensors, DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy,
  arrayMove, useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu } from '@/components/ContextMenu';
import { weekdayChipStyle, weekdaySelectStyle } from '@/components/workoutChrome';
import { NUTRITION_WEEKDAYS, nutritionWeekdayLabelKey } from './nutritionWeekday';
import { cardSurfaceStyle, primaryBtnStyle, primaryBtnSmall } from '@/components/ui';
import {
  cardBackgroundColor, errorTextColor, inputControlColors, mutedTextColor, separatorColor,
} from '@/components/formChrome';
import { createLatestWinsSaver, type LatestWinsSaver } from '@/lib/latestWinsSave';
import { FoodThumbnail } from '@/components/nutritionLibrary/FoodThumbnail';
import { FoodDetailsModal, type FoodDetailsRow } from '@/components/nutritionLibrary/FoodDetailsModal';
import { CatalogueAddRow, CataloguePicker, type CatalogueOption } from '@/components/CataloguePicker';
import { DEFAULT_NUTRITION_FREQUENCY, NUTRITION_FREQUENCIES, nutritionFrequencyLabel } from '@/lib/nutritionFrequency';
import { planGoalDetail } from '@/lib/nutritionPlanGoal';
import { MealPicker, MealThumbnail, type MealImageTarget } from '@/components/meals/MealImage';
import { NutritionGoalThumbnail, type NutritionGoalImageTarget } from '@/components/goalLibrary/NutritionGoalImage';

/**
 * A Nutrition Library food as the food pickers need it. `categories` is a list
 * because a food can belong to several (#501): migration 142 replaced the scalar
 * `category` column with the `nutrition_library_categories` catalogue and an M2M
 * junction, and `GET /nutrition-library` has returned `categories: [{id, slug}]`
 * ever since. Reading the dropped scalar here is what made the Food Type selector
 * render `nutrition_plan_templates.tree_component_type_undefined` (#812).
 */
interface LibraryItem { id: number; name: string; categories: string[]; quality_slugs: string[]; image_url: string | null; modified_at: string | null }

interface LibraryQuality { id: number; slug: string }
interface LibraryCategory { id: number; slug: string }
interface LibraryItemRow {
  id: number;
  name: string;
  /** `name` resolved into the viewer's locale (#643); absent on older payloads. */
  display_name?: string;
  image_url?: string | null;
  modified_at?: string | null;
  categories?: LibraryCategory[];
  qualities?: LibraryQuality[];
  quality_slugs?: string[];
}
interface LibraryListResponse {
  items: LibraryItemRow[];
  total: number;
  limit: number;
  offset: number;
}

/** GET /nutrition-library returns { items, total, limit, offset } since #350 (was a bare array). */
function normalizeLibraryItems(data: LibraryListResponse | LibraryItemRow[] | unknown): LibraryItem[] {
  const rows: LibraryItemRow[] = Array.isArray(data)
    ? data
    : (data && typeof data === 'object' && Array.isArray((data as LibraryListResponse).items))
      ? (data as LibraryListResponse).items
      : [];
  return rows.map((item) => ({
    id: item.id,
    // The food pickers show what the viewer reads; the API already resolved it.
    name: item.display_name ?? item.name,
    categories: Array.isArray(item.categories) ? item.categories.map((c) => c.slug) : [],
    quality_slugs: Array.isArray(item.quality_slugs)
      ? item.quality_slugs
      : Array.isArray(item.qualities)
        ? item.qualities.map((q) => q.slug)
        : [],
    image_url: item.image_url ?? null,
    modified_at: item.modified_at ?? null,
  }));
}

/**
 * The Food Type options this surface accepts, from
 * `GET <apiBase>/component-types` — the same constant the write routes validate
 * against (`api/src/domain/nutritionComponentTypes.ts`), so the selector can
 * never offer a value the CHECK would refuse. An assigned plan's set is narrower
 * than a template's, which is exactly why the list is not hardcoded here.
 */
interface ComponentTypesResponse { component_types: string[] }

/**
 * The label for a Food Type — a meal item's `component_type` or a Nutrition
 * Library food's own category, which the product calls the same thing and which
 * share one set of keys. Every slug either surface accepts has a
 * `tree_component_type_<slug>` entry in `locales/base/*.json`; a value from
 * outside that set falls back to the slug itself, because next-intl prints a
 * missing key verbatim (it has no `defaultValue` option — passing one is what
 * put `nutrition_plan_templates.tree_component_type_undefined` on screen rather
 * than a fallback, #812).
 */
const FOOD_TYPE_LABEL_SLUGS = [
  'main_dish', 'side', 'sauce', 'drink', 'dessert', 'other', 'additional',
] as const;

function foodTypeLabel(slug: string, translate: (key: string) => string): string {
  return (FOOD_TYPE_LABEL_SLUGS as readonly string[]).includes(slug)
    ? translate(`nutrition_plan_templates.tree_component_type_${slug}`)
    : slug;
}

/**
 * #2204: opening a food's details from any food in the tree. The tree provides the
 * opener once, so the three lists that show foods (meal items read and edit rows,
 * restrictions) need no prop threading.
 */
const FoodDetailsContext = React.createContext<(food: { id: number; name: string; imageUrl?: string | null }) => void>(() => {});

/** The food's picture and name, both opening its details. */
function FoodLink({ id, name, imageUrl, nameStyle }: { id: number; name: string; imageUrl?: string | null; nameStyle: React.CSSProperties }) {
  const open = React.useContext(FoodDetailsContext);
  return (
    <button
      type="button"
      title={name}
      onClick={() => open({ id, name, imageUrl })}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', padding: 0, margin: 0, cursor: 'pointer', font: 'inherit', color: 'inherit', textAlign: 'left', minWidth: 0, maxWidth: '100%' }}
    >
      <FoodThumbnail imageUrl={imageUrl ?? null} size={TREE_AVATAR_SIZE} />
      <span style={nameStyle}>{name}</span>
    </button>
  );
}

export interface MealItem {
  id: number;
  nutrition_library_item_id: number;
  item_name: string;
  component_type: string;
  /** The food's image, used for the meal's circular avatar (#1625). */
  item_image_url?: string | null;
  quantity: number | null;
  unit: string | null;
  position: number;
}

export interface HierMeal {
  id: number;
  /** #3328 stage 2 / #3841: the Base Meal this meal is — its only identity — with its localized name, description and image. */
  base_meal_id: number;
  meal_name: string;
  meal_description?: string | null;
  meal_image_url?: string | null;
  meal_image_thumbnail_url?: string | null;
  meal_modified_at?: string | null;
  notes: string | null;
  position: number;
  items: MealItem[];
}
export interface HierDay {
  id: number; weekday: number; position: number;
  meals: HierMeal[] | null;
}
export interface HierRestriction {
  id: number; position: number;
  nutrition_library_item_id: number; item_name: string; item_category: string;
  applies_all_days: number;
  item_image_url?: string | null;
}
export interface HierGoal {
  id: number; position: number;
  item_name: string; quantity: number | string | null; unit: string | null;
  frequency: string; applies_all_days: number;
  /** #932: the Nutrition Library food that illustrates the goal, if staff picked one. */
  nutrition_library_item_id?: number | null;
  illustration_name?: string | null;
  illustration_image_url?: string | null;
  /** #1717: the Nutrition Goal's own image, resolved by the API from the catalogue. */
  goal_image_url?: string | null;
  goal_image_thumbnail_url?: string | null;
  /** #3377: the System Nutrition Goal's name and description in the request locale. */
  goal_display_name?: string | null;
  /** #4671: the catalogue goal's name in the plan's scope; `null` for a legacy value no catalogue row holds. */
  goal_name?: string | null;
  goal_display_description?: string | null;
}

/**
 * #3377: what the shared goal image modal shows for a plan goal — the goal's own
 * full image (else the illustrating food's, #932), its localized name and description.
 */
export function goalImageTarget(g: HierGoal, label: string): NutritionGoalImageTarget {
  return {
    name: g.goal_display_name || label,
    description: g.goal_display_description ?? null,
    image_url: g.goal_image_url ?? g.illustration_image_url ?? null,
    image_thumbnail_url: g.goal_image_thumbnail_url ?? null,
  };
}
export interface Hierarchy {
  id: number; name: string; status: string;
  days: HierDay[] | null;
  /** #4699: the one frequency every restriction of the plan shares; absent on an older API. */
  restrictions_frequency?: string;
  restrictions: HierRestriction[];
  goals: HierGoal[];
}

/** #1625: one diameter for the meal and restriction avatars, in both the template and assigned-plan trees. */
const TREE_AVATAR_SIZE = 36;

/**
 * #3328 stage 2: a Base Meal as the meal pickers offer it — `GET <apiBase>/base-meals`,
 * every live meal Cordel administers, localized by the API. The tree fetches it
 * once and hands it down through {@link BaseMealsContext}.
 */
export interface BaseMealOption extends MealImageTarget {
  id: number;
  slug: string;
}
const BaseMealsContext = React.createContext<BaseMealOption[]>([]);

/** The image target a meal row's thumbnail opens: its Base Meal as the API reported it beside the meal. */
function mealImageTarget(meal: HierMeal, label: string): MealImageTarget {
  return {
    display_name: meal.meal_name ?? label,
    display_description: meal.meal_description ?? null,
    image_url: meal.meal_image_url ?? null,
    image_thumbnail_url: meal.meal_image_thumbnail_url ?? null,
    modified_at: meal.meal_modified_at ?? null,
  };
}

/** A meal's title: its Base Meal's name, localized by the API (#3841: there is no other). */
function mealLabel(meal: HierMeal): string {
  return meal.meal_name;
}

/**
 * #4671: a Nutrition Goal a plan goal may name — `GET <apiBase>/goal-options`,
 * the Nutrition Goals catalogue of the router's scope (System goals for a Base
 * template, System + the gym's own for a gym template or an assigned plan).
 * There is no list in this file: the catalogue is the only source.
 */
interface GoalOption { slug: string; name: string; is_system: boolean; image_url?: string | null; image_thumbnail_url?: string | null }


/* ---- Quality badge colors ---- */

const QUALITY_COLORS: Record<string, { bg: string; border: string; text: string }> = {
  protein:      { bg: '#eff6ff', border: '#bfdbfe', text: '#1d4ed8' },
  carbohydrate: { bg: '#f0fdf4', border: '#bbf7d0', text: '#15803d' },
};
const DEFAULT_QUALITY_COLOR = { bg: '#faf5ff', border: '#ddd6fe', text: '#7e22ce' };

function QualityBadge({ slug, t }: { slug: string; t: (k: string, opts?: any) => string }) {
  const c = QUALITY_COLORS[slug] ?? DEFAULT_QUALITY_COLOR;
  return (
    <span style={{
      background: c.bg, border: `1px solid ${c.border}`, color: c.text,
      borderRadius: 20, padding: '2px 8px', fontSize: 11, fontWeight: 500, flexShrink: 0,
    }}>
      {t(`nutrition_library.quality_${slug}`, { defaultValue: slug })}
    </span>
  );
}

export function NutritionPlanTree({
  templateId, hierarchy, canWrite, onChanged,
  apiBase = '/nutrition-plan-templates',
}: {
  templateId: number;
  hierarchy: Hierarchy;
  canWrite: boolean;
  onChanged: () => Promise<void> | void;
  apiBase?: string;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const base = `${apiBase}/${templateId}`;

  const [days, setDays] = useState<HierDay[]>(hierarchy.days ?? []);
  useEffect(() => { setDays(hierarchy.days ?? []); }, [hierarchy]);

  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  // The full rows, kept for the food details modal (#2204).
  const [libraryRows, setLibraryRows] = useState<FoodDetailsRow[]>([]);
  const [detailsFood, setDetailsFood] = useState<FoodDetailsRow | null>(null);
  useEffect(() => {
    // limit=200 is the API max; the picker needs the full catalog, not one page.
    apiFetch<LibraryListResponse>('/nutrition-library?limit=200')
      .then((data) => {
        setLibraryItems(normalizeLibraryItems(data));
        const rows = Array.isArray(data) ? data : (data as LibraryListResponse | undefined)?.items;
        setLibraryRows(Array.isArray(rows) ? (rows as unknown as FoodDetailsRow[]) : []);
      })
      .catch(() => { setLibraryItems([]); setLibraryRows([]); });
  }, [apiFetch]);
  const openFood = React.useCallback((food: { id: number; name: string; imageUrl?: string | null }) => {
    const row = libraryRows.find((r) => r.id === food.id);
    setDetailsFood(row ?? { id: food.id, name: food.name, image_url: food.imageUrl ?? null });
  }, [libraryRows]);

  // The Food Type options this surface accepts (#812). An assigned Nutrition
  // Plan's meal items take a narrower set than a template's, so the list comes
  // from the router serving this tree rather than being hardcoded here.
  const [componentTypes, setComponentTypes] = useState<string[]>([]);
  useEffect(() => {
    apiFetch<ComponentTypesResponse>(`${apiBase}/component-types`)
      .then((data) => setComponentTypes(Array.isArray(data?.component_types) ? data.component_types : []))
      .catch(() => setComponentTypes([]));
  }, [apiFetch, apiBase]);

  // #3328 stage 2: the meals a meal may be, from the router serving this tree.
  const [baseMeals, setBaseMeals] = useState<BaseMealOption[]>([]);
  useEffect(() => {
    apiFetch<BaseMealOption[]>(`${apiBase}/base-meals`)
      .then((data) => setBaseMeals(Array.isArray(data) ? data : []))
      .catch(() => setBaseMeals([]));
  }, [apiFetch, apiBase]);

  const [addingDay, setAddingDay] = useState(false);
  const [addDayWeekday, setAddDayWeekday] = useState('');
  const [removingDay, setRemovingDay] = useState<HierDay | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const usedWeekdays = new Set(days.map((d) => d.weekday));

  async function onDayDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIndex = days.findIndex((d) => d.id === active.id);
    const newIndex = days.findIndex((d) => d.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const reordered = arrayMove(days, oldIndex, newIndex);
    setDays(reordered);
    try {
      await apiFetch(`${base}/days/reorder`, { method: 'PUT', body: JSON.stringify({ order: reordered.map((d) => d.id) }) });
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
      await onChanged();
    }
  }

  async function addDay() {
    if (addDayWeekday === '') { toast(t('nutrition_plan_templates.tree_pick_weekday')); return; }
    setAddingDay(true);
    try {
      await apiFetch(`${base}/days`, { method: 'POST', body: JSON.stringify({ weekday: parseInt(addDayWeekday, 10) }) });
      setAddDayWeekday('');
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally { setAddingDay(false); }
  }

  async function removeDay() {
    if (!removingDay) return;
    try {
      await apiFetch(`${base}/days/${removingDay.id}`, { method: 'DELETE' });
      setRemovingDay(null);
      await onChanged();
    } catch (err: any) {
      setRemovingDay(null);
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    }
  }

  const availableWeekdays = NUTRITION_WEEKDAYS.filter((w) => !usedWeekdays.has(w));

  return (
    <FoodDetailsContext.Provider value={openFood}>
    <BaseMealsContext.Provider value={baseMeals}>
    <div style={{ padding: '12px 20px 18px 44px' }}>
      {detailsFood && <FoodDetailsModal item={detailsFood} onClose={() => setDetailsFood(null)} />}
      {canWrite && availableWeekdays.length > 0 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14 }}>
          <select value={addDayWeekday} onChange={(e) => setAddDayWeekday(e.target.value)} style={selectStyle}>
            <option value="">{t('nutrition_plan_templates.tree_select_weekday')}</option>
            {availableWeekdays.map((d) => (
              <option key={d} value={d}>{t(nutritionWeekdayLabelKey(d))}</option>
            ))}
          </select>
          <button onClick={addDay} disabled={addingDay} style={primaryBtnStyle()}>
            {addingDay ? t('nutrition_plan_templates.saving') : t('nutrition_plan_templates.tree_add_day')}
          </button>
        </div>
      )}

      {days.length === 0 ? (
        <p style={{ color: mutedTextColor, fontSize: 14, margin: '4px 0' }}>{t('nutrition_plan_templates.tree_no_days')}</p>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDayDragEnd}>
          <SortableContext items={days.map((d) => d.id)} strategy={verticalListSortingStrategy}>
            {days.map((day) => (
              <DayRow
                key={day.id}
                day={day}
                templateId={templateId}
                apiBase={apiBase}
                canWrite={canWrite}
                libraryItems={libraryItems}
                componentTypes={componentTypes}
                onRemoveDay={() => setRemovingDay(day)}
                usedWeekdays={usedWeekdays}
                onChanged={onChanged}
              />
            ))}
          </SortableContext>
        </DndContext>
      )}

      <RestrictionsSection
        templateId={templateId}
        apiBase={apiBase}
        restrictions={hierarchy.restrictions ?? []}
        frequency={hierarchy.restrictions_frequency ?? DEFAULT_NUTRITION_FREQUENCY}
        canWrite={canWrite}
        libraryItems={libraryItems}
        onChanged={onChanged}
      />

      <GoalsSection
        templateId={templateId}
        apiBase={apiBase}
        goals={hierarchy.goals ?? []}
        canWrite={canWrite}
        onChanged={onChanged}
      />

      <ConfirmDialog
        open={removingDay !== null}
        message={t('nutrition_plan_templates.tree_confirm_remove_day')}
        confirmLabel={t('nutrition_plan_templates.tree_remove_day')}
        cancelLabel={t('nutrition_plan_templates.cancel')}
        onConfirm={removeDay}
        onCancel={() => setRemovingDay(null)}
      />
    </div>
    </BaseMealsContext.Provider>
    </FoodDetailsContext.Provider>
  );
}

/* ---- DayRow ---- */

function DayRow({
  day, templateId, apiBase, canWrite, libraryItems, componentTypes, onRemoveDay, usedWeekdays, onChanged,
}: {
  day: HierDay;
  templateId: number;
  apiBase: string;
  canWrite: boolean;
  libraryItems: LibraryItem[];
  componentTypes: string[];
  onRemoveDay: () => void;
  usedWeekdays: Set<number>;
  onChanged: () => Promise<void> | void;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: day.id });

  const [meals, setMeals] = useState<HierMeal[]>(day.meals ?? []);
  useEffect(() => { setMeals(day.meals ?? []); }, [day]);

  const [addingMeal, setAddingMeal] = useState(false);
  const [addMealType, setAddMealType] = useState('');
  const baseMeals = React.useContext(BaseMealsContext);
  const [removingMeal, setRemovingMeal] = useState<HierMeal | null>(null);

  const base = `${apiBase}/${templateId}/days/${day.id}`;

  const [savingDay, setSavingDay] = useState(false);

  /** #3488: the day header is the control — changing it persists at once,
   * like every other edit of this tree and like the Assigned Training Plans'
   * weekday select, through the existing day `PUT` (meals move with the day). */
  async function changeWeekday(value: string) {
    const weekday = parseInt(value, 10);
    if (Number.isNaN(weekday) || weekday === day.weekday) return;
    setSavingDay(true);
    try {
      await apiFetch(base, { method: 'PUT', body: JSON.stringify({ weekday }) });
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally { setSavingDay(false); }
  }

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  async function onMealDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIndex = meals.findIndex((m) => m.id === active.id);
    const newIndex = meals.findIndex((m) => m.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const reordered = arrayMove(meals, oldIndex, newIndex);
    setMeals(reordered);
    try {
      await apiFetch(`${base}/meals/reorder`, { method: 'PUT', body: JSON.stringify({ order: reordered.map((m) => m.id) }) });
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
      await onChanged();
    }
  }

  async function addMeal() {
    if (!addMealType) { toast(t('nutrition_plan_templates.tree_select_meal_type_required')); return; }
    setAddingMeal(true);
    try {
      await apiFetch(`${base}/meals`, { method: 'POST', body: JSON.stringify({ base_meal_id: Number(addMealType) }) });
      setAddMealType('');
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally { setAddingMeal(false); }
  }

  async function removeMeal() {
    if (!removingMeal) return;
    try {
      await apiFetch(`${base}/meals/${removingMeal.id}`, { method: 'DELETE' });
      setRemovingMeal(null);
      await onChanged();
    } catch (err: any) {
      setRemovingMeal(null);
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    }
  }

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
    // #4306 (reversing #4265's recessed panel): the day is the Theme's card
    // surface — Card Background, Card Border, its width and radius — so no
    // App Background band shows between the plan card and its meal cards.
    ...cardSurfaceStyle,
    padding: '12px 14px',
    marginBottom: 12,
  };

  const weekdayLabel = t(nutritionWeekdayLabelKey(day.weekday));

  return (
    <div ref={setNodeRef} style={style}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        {canWrite && (
          <span {...attributes} {...listeners} style={{ cursor: 'grab', color: mutedTextColor, fontSize: 16, userSelect: 'none' }}>⠿</span>
        )}
        {/* #3488: the same pill as Assigned Training Plans (#971) — a `<select>`
            while editing, the value itself while reading. */}
        {canWrite ? (
          <select
            value={String(day.weekday)}
            onChange={(e) => changeWeekday(e.target.value)}
            disabled={savingDay}
            aria-label={t('nutrition_plan_templates.tree_day_label')}
            style={weekdaySelectStyle}
          >
            {NUTRITION_WEEKDAYS.filter((w) => w === day.weekday || !usedWeekdays.has(w)).map((w) => (
              <option key={w} value={w}>{t(nutritionWeekdayLabelKey(w))}</option>
            ))}
          </select>
        ) : (
          <span style={weekdayChipStyle}>{weekdayLabel}</span>
        )}
        <span style={{ flex: 1 }} />
        {canWrite && (
          <ContextMenu
            ariaLabel={t('nutrition_plan_templates.col_actions')}
            items={[
              { label: t('nutrition_plan_templates.tree_remove_day'), onClick: onRemoveDay, danger: true },
            ]}
          />
        )}
      </div>

      <div style={{ paddingLeft: canWrite ? 26 : 0 }}>
        {meals.length === 0 && (
          <p style={{ color: mutedTextColor, fontSize: 13, margin: '0 0 8px' }}>{t('nutrition_plan_templates.tree_no_meals')}</p>
        )}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onMealDragEnd}>
          <SortableContext items={meals.map((m) => m.id)} strategy={verticalListSortingStrategy}>
            {meals.map((meal) => (
              <MealRow
                key={meal.id}
                meal={meal}
                templateId={templateId}
                apiBase={apiBase}
                dayId={day.id}
                canWrite={canWrite}
                libraryItems={libraryItems}
                componentTypes={componentTypes}
                onRemove={() => setRemovingMeal(meal)}
                onChanged={onChanged}
              />
            ))}
          </SortableContext>
        </DndContext>

        {canWrite && (
          <CatalogueAddRow
            label={t('nutrition_plan_templates.tree_add_meal')}
            adding={addingMeal}
            onAdd={addMeal}
            picker={(
              <MealPicker
                value={addMealType ? Number(addMealType) : null}
                meals={baseMeals}
                placeholder={t('nutrition_plan_templates.tree_select_meal_type')}
                onChange={(id) => setAddMealType(String(id))}
              />
            )}
          />
        )}
      </div>

      <ConfirmDialog
        open={removingMeal !== null}
        message={t('nutrition_plan_templates.tree_confirm_remove_meal')}
        confirmLabel={t('nutrition_plan_templates.tree_remove_meal')}
        cancelLabel={t('nutrition_plan_templates.cancel')}
        onConfirm={removeMeal}
        onCancel={() => setRemovingMeal(null)}
      />
    </div>
  );
}

/* ---- MealRow ---- */

function MealRow({
  meal, templateId, apiBase, dayId, canWrite, libraryItems, componentTypes, onRemove, onChanged,
}: {
  meal: HierMeal;
  templateId: number;
  apiBase: string;
  dayId: number;
  canWrite: boolean;
  libraryItems: LibraryItem[];
  componentTypes: string[];
  onRemove: () => void;
  onChanged: () => Promise<void> | void;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: meal.id });

  // #2661: an expanded meal is its editor — there is no separate Edit mode and
  // no Save/Cancel. The meal type persists on change, the notes on blur.
  const [expanded, setExpanded] = useState(false);
  const baseMeals = React.useContext(BaseMealsContext);
  // #3328 stage 2: the meal is chosen by its Base Meal id.
  const [mealTypeVal, setMealTypeVal] = useState(String(meal.base_meal_id));
  const [notesVal, setNotesVal] = useState(meal.notes ?? '');
  const base = `${apiBase}/${templateId}/days/${dayId}/meals/${meal.id}`;

  const save = useAutosave<{ base_meal_id: string; notes: string }>(
    (v) => apiFetch(base, {
      method: 'PUT',
      body: JSON.stringify({ base_meal_id: v.base_meal_id ? Number(v.base_meal_id) : undefined, notes: v.notes.trim() || null }),
    }),
    onChanged,
    (err) => toast(err?.message ?? t('nutrition_plan_templates.error_generic')),
  );

  useEffect(() => {
    if (save.dirty) return; // never overwrite an edit the server has not acknowledged
    setMealTypeVal(String(meal.base_meal_id));
    setNotesVal(meal.notes ?? '');
  }, [meal]);

  function changeMealType(value: string) {
    setMealTypeVal(value);
    save.persist({ base_meal_id: value, notes: notesVal });
  }

  function commitNotes() {
    if (notesVal === (meal.notes ?? '') && !save.dirty) return;
    save.persist({ base_meal_id: mealTypeVal, notes: notesVal });
  }

  const compactSummary = meal.items.length > 0
    ? meal.items.map((i) => `${i.item_name}${i.quantity ? ` ${i.quantity}${i.unit ?? ''}` : ''}`).join(' · ')
    : null;

  const mealStyle: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
    background: cardBackgroundColor,
    border: `var(--gd-card-border-width, 1px) solid ${separatorColor}`,
    borderRadius: 6,
    marginBottom: 8,
    overflow: 'hidden',
  };

  return (
    <div ref={setNodeRef} style={mealStyle}>
      {/* Header — always visible; clicking the row toggles expand */}
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '9px 12px', cursor: 'pointer', userSelect: 'none' }}
        onClick={() => setExpanded((e) => !e)}
      >
        {canWrite && (
          <span
            {...attributes} {...listeners}
            style={{ cursor: 'grab', color: mutedTextColor, fontSize: 14, flexShrink: 0 }}
            onClick={(e) => e.stopPropagation()}
          >⠿</span>
        )}
        <span style={{ color: mutedTextColor, fontSize: 11, flexShrink: 0 }}>{expanded ? '▼' : '▶'}</span>
        {/* #3328 stage 2: a meal's avatar is its Base Meal's image, opening the one shared meal modal. */}
        <MealThumbnail meal={mealImageTarget(meal, mealLabel(meal))} size={TREE_AVATAR_SIZE} />
        <span style={{ fontWeight: 600, fontSize: 14, flexShrink: 0 }}>
          {/* #1785 / #3841: the meal's Base Meal identifies the section; there is no other name. */}
          {mealLabel(meal)}
        </span>
        {!expanded && compactSummary && (
          <span style={{ fontSize: 12.5, color: mutedTextColor, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {' · '}{compactSummary}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {canWrite && expanded && <AutosaveStatus state={save.state} onRetry={save.retry} t={t} />}
        {canWrite && (
          <span onClick={(e) => e.stopPropagation()}>
            <ContextMenu
              ariaLabel={t('nutrition_plan_templates.col_actions')}
              items={[{ label: t('nutrition_plan_templates.tree_remove_meal'), onClick: onRemove, danger: true }]}
            />
          </span>
        )}
      </div>

      {/* Expanded, read-only (no write access) */}
      {expanded && !canWrite && meal.items.length > 0 && (
        <div style={{ borderTop: `1px solid ${separatorColor}`, padding: '8px 12px 10px' }}>
          <ItemsReadView items={meal.items} libraryItems={libraryItems} t={t} />
        </div>
      )}
      {expanded && !canWrite && meal.items.length === 0 && (
        <div style={{ borderTop: `1px solid ${separatorColor}`, padding: '8px 12px' }}>
          <p style={{ color: mutedTextColor, fontSize: 12.5, margin: 0 }}>{t('nutrition_plan_templates.tree_no_items')}</p>
        </div>
      )}

      {/* Expanded, editable: the meal opens straight into its editor (#2661) */}
      {expanded && canWrite && (
        <div style={{ borderTop: `1px solid ${separatorColor}`, padding: '12px 12px 14px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 10, marginBottom: 10 }}>
            <div>
              <span style={microLabel}>{t('nutrition_plan_templates.tree_label_meal_type')}</span>
              <MealPicker
                value={mealTypeVal ? Number(mealTypeVal) : null}
                meals={baseMeals}
                // A meal whose Base Meal Cordel has since deactivated or deleted still reads.
                current={{ id: meal.base_meal_id, ...mealImageTarget(meal, mealLabel(meal)) }}
                placeholder={t('nutrition_plan_templates.tree_select_meal_type')}
                onChange={(id) => changeMealType(String(id))}
              />
            </div>
          </div>
          <div style={{ marginBottom: 12 }}>
            <span style={microLabel}>{t('nutrition_plan_templates.tree_label_notes')}</span>
            <textarea
              value={notesVal}
              onChange={(e) => { setNotesVal(e.target.value); save.markDirty(); }}
              onBlur={commitNotes}
              rows={2}
              style={{ ...selectStyle, width: '100%', boxSizing: 'border-box' as const, resize: 'vertical', fontFamily: 'inherit' }}
            />
          </div>

          <MealItemsEditor
            templateId={templateId}
            apiBase={apiBase}
            dayId={dayId}
            mealId={meal.id}
            items={meal.items}
            libraryItems={libraryItems}
            componentTypes={componentTypes}
            canWrite={canWrite}
            onChanged={onChanged}
          />
        </div>
      )}
    </div>
  );
}

/* ---- Autosave (#2661) ---- */

type AutosaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Persists every change through `createLatestWinsSaver`, so rapid edits are
 * sent in order and a stale request never overwrites a newer value. `dirty`
 * is true from the first local edit until the newest value is acknowledged;
 * the caller uses it to keep the server's refetched row from overwriting an
 * edit in progress. A failed save keeps the edit on screen and can be retried.
 */
function useAutosave<T>(
  send: (value: T) => Promise<unknown>,
  onSaved: () => Promise<void> | void,
  onFailed: (err: any) => void,
) {
  const [state, setState] = useState<AutosaveState>('idle');
  const dirtyRef = useRef(false);
  const lastRef = useRef<T | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;
  const savedRef = useRef(onSaved);
  savedRef.current = onSaved;
  const failedRef = useRef(onFailed);
  failedRef.current = onFailed;
  const saverRef = useRef<LatestWinsSaver<T> | null>(null);
  if (!saverRef.current) {
    saverRef.current = createLatestWinsSaver<T>((v) => sendRef.current(v), {
      onStart: () => setState('saving'),
      onSuccess: () => {
        dirtyRef.current = false;
        setState('saved');
        void savedRef.current();
      },
      onError: (err) => {
        setState('error');
        failedRef.current(err);
      },
    });
  }
  return {
    state,
    get dirty() { return dirtyRef.current; },
    markDirty() { dirtyRef.current = true; },
    persist(value: T) {
      dirtyRef.current = true;
      lastRef.current = value;
      void saverRef.current!.save(value);
    },
    retry() {
      if (lastRef.current !== null) void saverRef.current!.save(lastRef.current);
    },
  };
}

function AutosaveStatus({ state, onRetry, t }: { state: AutosaveState; onRetry: () => void; t: (k: string) => string }) {
  if (state === 'idle') return null;
  if (state === 'error') {
    return (
      <span role="alert" style={{ fontSize: 11.5, color: errorTextColor, whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
        {t('nutrition_plan_templates.autosave_failed')}{' '}
        <button type="button" onClick={onRetry} style={retryLinkStyle}>{t('nutrition_plan_templates.autosave_retry')}</button>
      </span>
    );
  }
  return (
    <span aria-live="polite" style={{ fontSize: 11.5, color: mutedTextColor, whiteSpace: 'nowrap' }}>
      {state === 'saving' ? t('nutrition_plan_templates.saving') : t('nutrition_plan_templates.autosave_saved')}
    </span>
  );
}

/* ---- ItemsReadView — read-only food items with quality badges ---- */

function ItemsReadView({
  items, libraryItems, t,
}: {
  items: MealItem[];
  libraryItems: LibraryItem[];
  t: (k: string, opts?: any) => string;
}) {
  return (
    <div>
      {items.map((item, idx) => {
        const libItem = (Array.isArray(libraryItems) ? libraryItems : []).find((l) => l.id === item.nutrition_library_item_id);
        return (
          <React.Fragment key={item.id}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 0' }}>
              <FoodLink id={item.nutrition_library_item_id} name={item.item_name} imageUrl={item.item_image_url} nameStyle={{ fontSize: 13, fontWeight: 500 }} />
              {libItem && (libItem.quality_slugs ?? []).map((slug) => (
                <QualityBadge key={slug} slug={slug} t={t} />
              ))}
              <span style={{ flex: 1 }} />
              <span style={{ fontSize: 11.5, color: mutedTextColor }}>
                {foodTypeLabel(item.component_type, t)}
              </span>
              {item.quantity != null && (
                <span style={{ fontSize: 12.5, color: mutedTextColor }}>{item.quantity}{item.unit ?? ''}</span>
              )}
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}

/* ---- MealItemsEditor ---- */

const ItemDragContext = React.createContext<Record<string, any> | null>(null);

/** Sortable wrapper for one food row; the handle inside it is `ItemDragHandle`. */
function SortableItem({ id, enabled, children }: { id: number; enabled: boolean; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: !enabled });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : 1 }}>
      <ItemDragContext.Provider value={{ ...attributes, ...listeners }}>{children}</ItemDragContext.Provider>
    </div>
  );
}

function ItemDragHandle() {
  const handleProps = React.useContext(ItemDragContext);
  return <span {...(handleProps ?? {})} style={{ cursor: 'grab', color: mutedTextColor, fontSize: 14, flexShrink: 0 }}>⠿</span>;
}

/** One ingredient row's editable fields, as the inputs hold them (#2661). */
interface ItemDraft {
  foodType: string;
  itemId: string;
  qty: string;
  unit: string;
}

function MealItemsEditor({
  templateId, apiBase, dayId, mealId, items, libraryItems, componentTypes, canWrite, onChanged,
}: {
  templateId: number;
  apiBase: string;
  dayId: number;
  mealId: number;
  items: MealItem[];
  libraryItems: LibraryItem[];
  componentTypes: string[];
  canWrite: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const foods = Array.isArray(libraryItems) ? libraryItems : [];

  // #1784: items are reordered by dragging; the list is held locally so the row
  // lands where it was dropped before the server answers.
  const [ordered, setOrdered] = useState<MealItem[]>(items);
  useEffect(() => { setOrdered(items); }, [items]);
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  async function onItemDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIndex = ordered.findIndex((i) => i.id === active.id);
    const newIndex = ordered.findIndex((i) => i.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const reordered = arrayMove(ordered, oldIndex, newIndex);
    setOrdered(reordered);
    try {
      await apiFetch(`${base}/reorder`, { method: 'PUT', body: JSON.stringify({ order: reordered.map((i) => i.id) }) });
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
      await onChanged();
    }
  }

  /**
   * The Food Type options, in the order the API declares them (product order,
   * not alphabetical). A type is offered when this surface accepts it and at
   * least one food carries it — so picking one always yields a Food to choose,
   * and saving it always passes the meal-item CHECK. A type already stored on an
   * item of this meal is offered too, even if no food carries it any more, so
   * editing that item cannot silently change its Food Type.
   */
  const foodCategories = new Set(foods.flatMap((i) => i.categories));
  const storedTypes = new Set(items.map((i) => i.component_type));
  const availableFoodTypes = componentTypes.filter(
    (ct) => foodCategories.has(ct) || storedTypes.has(ct),
  );

  // Add form
  const [addFoodType, setAddFoodType] = useState('');
  const [addItemId, setAddItemId] = useState('');
  const [addQty, setAddQty] = useState('');
  const [addUnit, setAddUnit] = useState('g');
  const [adding, setAdding] = useState(false);

  const [removingId, setRemovingId] = useState<number | null>(null);

  const base = `${apiBase}/${templateId}/days/${dayId}/meals/${mealId}/items`;

  // Filtered foods for add form
  const addFilteredItems = addFoodType ? foods.filter((i) => i.categories.includes(addFoodType)) : [];
  const selectedAddItem = addFilteredItems.find((i) => i.id === Number(addItemId));

  function handleAddFoodTypeChange(newType: string) {
    setAddFoodType(newType);
    setAddItemId(''); // clear food selection when type changes
  }

  async function addItem() {
    if (!addFoodType || !addItemId) {
      toast(t('nutrition_plan_templates.tree_item_required'));
      return;
    }
    setAdding(true);
    try {
      await apiFetch(base, {
        method: 'POST',
        body: JSON.stringify({
          nutrition_library_item_id: parseInt(addItemId, 10),
          component_type: addFoodType,
          quantity: addQty ? parseFloat(addQty) : null,
          unit: addUnit.trim() || null,
        }),
      });
      setAddItemId('');
      setAddQty('');
      setAddUnit('g');
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally { setAdding(false); }
  }

  async function removeItem() {
    if (removingId == null) return;
    try {
      await apiFetch(`${base}/${removingId}`, { method: 'DELETE' });
      setRemovingId(null);
      await onChanged();
    } catch (err: any) {
      setRemovingId(null);
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    }
  }

  return (
    <div style={{ borderTop: `1px solid ${separatorColor}`, paddingTop: 10 }}>
      <span style={microLabel}>{t('nutrition_plan_templates.tree_label_items')}</span>
      {items.length === 0 && (
        <p style={{ color: mutedTextColor, fontSize: 12.5, margin: '4px 0 8px' }}>{t('nutrition_plan_templates.tree_no_items')}</p>
      )}

      {/* Items list */}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onItemDragEnd}>
      <SortableContext items={ordered.map((i) => i.id)} strategy={verticalListSortingStrategy}>
      {ordered.map((item) => (
        <SortableItem key={item.id} id={item.id} enabled={canWrite}>
          <ItemEditRow
            item={item}
            url={`${base}/${item.id}`}
            foods={foods}
            componentTypes={componentTypes}
            availableFoodTypes={availableFoodTypes}
            onChanged={onChanged}
            onRemove={() => setRemovingId(item.id)}
          />
        </SortableItem>
      ))}
      </SortableContext>
      </DndContext>

      {/* Add form */}
      {canWrite && (
        <div style={{ marginTop: 10, background: cardBackgroundColor, border: `1px solid ${separatorColor}`, borderRadius: 5, padding: '8px' }}>
          <div style={ITEM_ROW_STYLE}>
            <span aria-hidden="true" style={ITEM_IDENTITY_COL} />
            <div style={ITEM_FOOD_TYPE_COL}>
              <span style={microLabel}>{t('nutrition_plan_templates.tree_label_food_type')}</span>
              <select
                value={addFoodType}
                onChange={(e) => handleAddFoodTypeChange(e.target.value)}
                style={{ ...microSelect, width: '100%' }}
              >
                <option value="">—</option>
                {availableFoodTypes.map((cat) => (
                  <option key={cat} value={cat}>
                    {foodTypeLabel(cat, t)}
                  </option>
                ))}
              </select>
            </div>
            <div style={ITEM_FOOD_COL}>
              <span style={microLabel}>{t('nutrition_plan_templates.tree_label_food')}</span>
              <select
                value={addItemId}
                onChange={(e) => setAddItemId(e.target.value)}
                style={{ ...microSelect, width: '100%' }}
                disabled={!addFoodType}
              >
                <option value="">—</option>
                {addFilteredItems.map((o) => (
                  <option key={o.id} value={o.id}>{o.name}</option>
                ))}
              </select>
            </div>
            <div style={ITEM_QTY_COL}>
              <span style={microLabel}>{t('nutrition_plan_templates.tree_goal_quantity')}</span>
              <input
                type="number" min="0" step="0.1"
                value={addQty}
                onChange={(e) => setAddQty(e.target.value)}
                style={{ ...microSelect, width: '100%', boxSizing: 'border-box' as const }}
              />
            </div>
            <div style={ITEM_UNIT_COL}>
              <span style={microLabel}>{t('nutrition_plan_templates.tree_goal_unit')}</span>
              <input
                value={addUnit}
                onChange={(e) => setAddUnit(e.target.value)}
                style={{ ...microSelect, width: '100%', boxSizing: 'border-box' as const }}
              />
            </div>
            <span style={ITEM_TRAILING_COL}>
              <button onClick={addItem} disabled={adding} style={primaryBtnSmall()}>
                {t('nutrition_plan_templates.tree_add_item')}
              </button>
            </span>
          </div>
          {(selectedAddItem?.quality_slugs ?? []).length > 0 && (
            <div style={{ display: 'flex', gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
              {(selectedAddItem?.quality_slugs ?? []).map((slug) => (
                <QualityBadge key={slug} slug={slug} t={t as any} />
              ))}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={removingId !== null}
        message={t('nutrition_plan_templates.tree_confirm_remove_item')}
        confirmLabel={t('nutrition_plan_templates.tree_remove_item')}
        cancelLabel={t('nutrition_plan_templates.cancel')}
        onConfirm={removeItem}
        onCancel={() => setRemovingId(null)}
      />
    </div>
  );
}

/* ---- Meal item columns (#3408) ---- */

/**
 * The columns every ingredient row of a meal shares, the add row included:
 * the drag handle + picture + name area, Food Type, Food, Qty, Unit and the
 * trailing status/action area each take a fixed basis, so a long food name
 * (or a status message) never moves the controls after it. A name that does
 * not fit is truncated and keeps its full text in the link's `title`.
 */
const ITEM_ROW_STYLE: React.CSSProperties = { display: 'flex', gap: 6, flexWrap: 'wrap', minWidth: 0, alignItems: 'flex-end' };
const ITEM_IDENTITY_COL: React.CSSProperties = { flex: '0 0 200px', maxWidth: '100%', minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, alignSelf: 'center' };
const ITEM_FOOD_TYPE_COL: React.CSSProperties = { flex: '0 0 130px', minWidth: 0 };
const ITEM_FOOD_COL: React.CSSProperties = { flex: '1 1 130px', minWidth: 130 };
const ITEM_QTY_COL: React.CSSProperties = { flex: '0 0 64px' };
const ITEM_UNIT_COL: React.CSSProperties = { flex: '0 0 52px' };
const ITEM_TRAILING_COL: React.CSSProperties = { flex: '0 0 150px', alignSelf: 'center', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, textAlign: 'right' };
const ITEM_NAME_STYLE: React.CSSProperties = { fontSize: 13, fontWeight: 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/* ---- ItemEditRow (#2661) ---- */

/**
 * One ingredient of an expanded meal, always in its editable form. Every
 * change persists by itself: the Food on selection, the quantity and unit on
 * blur. Changing the Food Type clears the Food, and nothing is sent until a
 * Food of that type is chosen, so an incomplete row is never written.
 */
function ItemEditRow({
  item, url, foods, componentTypes, availableFoodTypes, onChanged, onRemove,
}: {
  item: MealItem;
  url: string;
  foods: LibraryItem[];
  componentTypes: string[];
  availableFoodTypes: string[];
  onChanged: () => Promise<void> | void;
  onRemove: () => void;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const [draft, setDraft] = useState<ItemDraft>(() => draftFromItem(item, foods, componentTypes));
  const save = useAutosave<ItemDraft>(
    (d) => apiFetch(url, {
      method: 'PUT',
      body: JSON.stringify({
        nutrition_library_item_id: parseInt(d.itemId, 10),
        component_type: d.foodType,
        quantity: d.qty ? parseFloat(d.qty) : null,
        unit: d.unit.trim() || null,
      }),
    }),
    onChanged,
    (err) => toast(err?.message ?? t('nutrition_plan_templates.error_generic')),
  );

  useEffect(() => {
    if (save.dirty) return; // a refetch never overwrites an edit not yet acknowledged
    setDraft(draftFromItem(item, foods, componentTypes));
  }, [item, foods.length]);

  function persist(next: ItemDraft) {
    setDraft(next);
    if (!next.foodType || !next.itemId) { save.markDirty(); return; }
    save.persist(next);
  }

  function commitText() {
    const stored = draftFromItem(item, foods, componentTypes);
    if (!save.dirty && draft.qty === stored.qty && draft.unit === stored.unit) return;
    persist(draft);
  }

  const filtered = draft.foodType ? foods.filter((i) => i.categories.includes(draft.foodType)) : [];
  const selected = filtered.find((i) => i.id === Number(draft.itemId));
  const incomplete = !draft.foodType || !draft.itemId;

  return (
    <div style={{ background: cardBackgroundColor, border: `1px solid ${separatorColor}`, borderRadius: 4, padding: '8px', marginBottom: 4 }}>
      <div style={{ ...ITEM_ROW_STYLE, padding: '4px 0' }}>
        <span style={ITEM_IDENTITY_COL}>
          <ItemDragHandle />
          <FoodLink id={item.nutrition_library_item_id} name={item.item_name} imageUrl={item.item_image_url} nameStyle={ITEM_NAME_STYLE} />
        </span>
        <div style={ITEM_FOOD_TYPE_COL}>
          <span style={microLabel}>{t('nutrition_plan_templates.tree_label_food_type')}</span>
          <select
            value={draft.foodType}
            onChange={(e) => persist({ ...draft, foodType: e.target.value, itemId: '' })}
            style={{ ...microSelect, width: '100%' }}
          >
            <option value="">—</option>
            {availableFoodTypes.map((cat) => (
              <option key={cat} value={cat}>{foodTypeLabel(cat, t)}</option>
            ))}
          </select>
        </div>
        <div style={ITEM_FOOD_COL}>
          <span style={microLabel}>{t('nutrition_plan_templates.tree_label_food')}</span>
          <select
            value={draft.itemId}
            onChange={(e) => persist({ ...draft, itemId: e.target.value })}
            style={{ ...microSelect, width: '100%' }}
            disabled={!draft.foodType}
          >
            <option value="">—</option>
            {filtered.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
        </div>
        <div style={ITEM_QTY_COL}>
          <span style={microLabel}>{t('nutrition_plan_templates.tree_goal_quantity')}</span>
          <input
            type="number" min="0" step="0.1"
            value={draft.qty}
            onChange={(e) => { setDraft({ ...draft, qty: e.target.value }); save.markDirty(); }}
            onBlur={commitText}
            onKeyDown={(e) => { if (e.key === 'Enter') commitText(); }}
            style={{ ...microSelect, width: '100%', boxSizing: 'border-box' as const }}
          />
        </div>
        <div style={ITEM_UNIT_COL}>
          <span style={microLabel}>{t('nutrition_plan_templates.tree_goal_unit')}</span>
          <input
            value={draft.unit}
            onChange={(e) => { setDraft({ ...draft, unit: e.target.value }); save.markDirty(); }}
            onBlur={commitText}
            onKeyDown={(e) => { if (e.key === 'Enter') commitText(); }}
            style={{ ...microSelect, width: '100%', boxSizing: 'border-box' as const }}
          />
        </div>
        <span style={ITEM_TRAILING_COL}>
          {incomplete
            ? <span style={{ fontSize: 11.5, color: mutedTextColor }}>{t('nutrition_plan_templates.tree_item_choose_food')}</span>
            : <AutosaveStatus state={save.state} onRetry={save.retry} t={t} />}
          <button
            type="button"
            onClick={onRemove}
            aria-label={t('nutrition_plan_templates.tree_remove_item')}
            style={{ ...removeBtnStyle, marginLeft: 0 }}
          >×</button>
        </span>
      </div>
      {(selected?.quality_slugs ?? []).length > 0 && (
        <div style={{ display: 'flex', gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
          {(selected?.quality_slugs ?? []).map((slug) => (
            <QualityBadge key={slug} slug={slug} t={t as any} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The row's fields from the stored item. The stored `component_type` is the
 * Food Type that was chosen, so it is what the selector opens on; it falls
 * back only when the food no longer carries that type — otherwise the Food
 * dropdown, which filters on the selected type, would come up empty — and
 * then only to a category this surface also accepts.
 */
function draftFromItem(item: MealItem, foods: LibraryItem[], componentTypes: string[]): ItemDraft {
  const libItem = foods.find((l) => l.id === item.nutrition_library_item_id);
  const storedIsStillACategory = libItem ? libItem.categories.includes(item.component_type) : true;
  const fallbackType = libItem?.categories.find((c) => componentTypes.includes(c));
  return {
    foodType: storedIsStillACategory ? item.component_type : (fallbackType ?? item.component_type),
    itemId: String(item.nutrition_library_item_id),
    qty: item.quantity != null ? String(item.quantity) : '',
    unit: item.unit ?? 'g',
  };
}

/* ---- Entries of the restrictions and the goals (#4699) ---- */

/**
 * A list whose entries are ordered by dragging. The order is held locally, so an entry lands
 * where it was dropped before the server answers, and the refetch settles it either way.
 */
function SortableEntries<T extends { id: number }>({ entries, reorderUrl, canWrite, onChanged, children }: {
  entries: T[];
  reorderUrl: string;
  canWrite: boolean;
  onChanged: () => Promise<void> | void;
  children: (entry: T) => React.ReactNode;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const [ordered, setOrdered] = useState<T[]>(entries);
  useEffect(() => { setOrdered(entries); }, [entries]);
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  async function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = ordered.findIndex((e) => e.id === active.id);
    const to = ordered.findIndex((e) => e.id === over.id);
    if (from < 0 || to < 0) return;
    const reordered = arrayMove(ordered, from, to);
    setOrdered(reordered);
    try {
      await apiFetch(reorderUrl, { method: 'PUT', body: JSON.stringify({ order: reordered.map((e) => e.id) }) });
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    }
    await onChanged();
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={ordered.map((e) => e.id)} strategy={verticalListSortingStrategy}>
        {ordered.map((entry) => (
          <SortableItem key={entry.id} id={entry.id} enabled={canWrite}>{children(entry)}</SortableItem>
        ))}
      </SortableContext>
    </DndContext>
  );
}

/** One restriction or goal: its row, and in Edit mode the editor it expands to, as a meal does (#2661). */
function EntryCard({ identity, summary, canWrite, status, removeLabel, onRemove, children }: {
  /** The entry's thumbnail and name. */
  identity: React.ReactNode;
  summary: string;
  canWrite: boolean;
  status: React.ReactNode;
  removeLabel: string;
  onRemove: () => void;
  /** The editor. */
  children: React.ReactNode;
}) {
  const t = useTranslations();
  const [expanded, setExpanded] = useState(false);
  return (
    <div style={entryCardStyle}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '6px 12px' }}>
        {canWrite && <ItemDragHandle />}
        {canWrite && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={t('nutrition_plan_templates.tree_edit_entry')}
            onClick={() => setExpanded((e) => !e)}
            style={entryToggleStyle}
          >{expanded ? '▼' : '▶'}</button>
        )}
        {identity}
        <span style={{ fontSize: 12.5, color: mutedTextColor }}>{summary}</span>
        <span style={{ flex: 1 }} />
        {canWrite && status}
        {canWrite && <button type="button" onClick={onRemove} aria-label={removeLabel} style={{ ...removeBtnStyle, marginLeft: 0 }}>×</button>}
      </div>
      {canWrite && expanded && (
        <div style={{ borderTop: `1px solid ${separatorColor}`, padding: '10px 12px 12px' }}>{children}</div>
      )}
    </div>
  );
}

/** The seven weekly frequencies: a goal's own, or the one the restrictions share. */
function FrequencySelect({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const t = useTranslations();
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      aria-label={t('nutrition_plan_templates.tree_goal_frequency')}
      style={microSelect}
    >
      {NUTRITION_FREQUENCIES.map((f) => (
        <option key={f} value={f}>{nutritionFrequencyLabel(t, f)}</option>
      ))}
    </select>
  );
}

/* ---- RestrictionsSection ---- */

const foodOption = (food: LibraryItem): CatalogueOption => ({ id: food.id, name: food.name, imageUrl: food.image_url, stamp: food.modified_at });

function RestrictionsSection({
  templateId, apiBase, restrictions, frequency, canWrite, libraryItems, onChanged,
}: {
  templateId: number;
  apiBase: string;
  restrictions: HierRestriction[];
  frequency: string;
  canWrite: boolean;
  libraryItems: LibraryItem[];
  onChanged: () => Promise<void> | void;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const [addItemId, setAddItemId] = useState('');
  const [adding, setAdding] = useState(false);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [savingFrequency, setSavingFrequency] = useState(false);

  const base = `${apiBase}/${templateId}/restrictions`;
  const options = (Array.isArray(libraryItems) ? libraryItems : []).map(foodOption);

  async function changeFrequency(value: string) {
    setSavingFrequency(true);
    try {
      await apiFetch(`${apiBase}/${templateId}/restrictions-frequency`, { method: 'PUT', body: JSON.stringify({ frequency: value }) });
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally { setSavingFrequency(false); }
  }

  async function addRestriction() {
    if (!addItemId) { toast(t('nutrition_plan_templates.tree_pick_restriction_item')); return; }
    setAdding(true);
    try {
      await apiFetch(base, {
        method: 'POST',
        body: JSON.stringify({ nutrition_library_item_id: parseInt(addItemId, 10) }),
      });
      setAddItemId('');
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally { setAdding(false); }
  }

  async function removeRestriction() {
    if (removingId == null) return;
    try {
      await apiFetch(`${base}/${removingId}`, { method: 'DELETE' });
      setRemovingId(null);
      await onChanged();
    } catch (err: any) {
      setRemovingId(null);
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    }
  }

  return (
    <div style={sectionStyle}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <h3 style={{ ...sectionHeaderStyle, margin: 0 }}>{t('nutrition_plan_templates.tree_section_restrictions')}</h3>
        {canWrite
          ? <FrequencySelect value={frequency} onChange={changeFrequency} disabled={savingFrequency} />
          : restrictions.length > 0 && <span style={{ fontSize: 12.5, color: mutedTextColor }}>{nutritionFrequencyLabel(t, frequency)}</span>}
      </div>
      {restrictions.length === 0 && (
        <p style={{ color: mutedTextColor, fontSize: 13, margin: '0 0 8px' }}>{t('nutrition_plan_templates.tree_no_restrictions')}</p>
      )}
      <SortableEntries entries={restrictions} reorderUrl={`${base}/reorder`} canWrite={canWrite} onChanged={onChanged}>
        {(r) => (
          <RestrictionEntry
            restriction={r}
            url={`${base}/${r.id}`}
            options={options}
            canWrite={canWrite}
            onChanged={onChanged}
            onRemove={() => setRemovingId(r.id)}
          />
        )}
      </SortableEntries>
      {canWrite && (
        <CatalogueAddRow
          label={t('nutrition_plan_templates.tree_add_restriction')}
          adding={adding}
          onAdd={addRestriction}
          picker={(
            <CataloguePicker
              value={addItemId ? Number(addItemId) : null}
              options={options}
              placeholder={t('nutrition_plan_templates.tree_pick_restriction_item')}
              onChange={(id) => setAddItemId(String(id))}
            />
          )}
        />
      )}
      <ConfirmDialog
        open={removingId !== null}
        message={t('nutrition_plan_templates.tree_confirm_remove_restriction')}
        confirmLabel={t('nutrition_plan_templates.tree_remove_restriction')}
        cancelLabel={t('nutrition_plan_templates.cancel')}
        onConfirm={removeRestriction}
        onCancel={() => setRemovingId(null)}
      />
    </div>
  );
}

/** A restriction: the food it forbids, changed in place so the entry keeps its id. */
function RestrictionEntry({ restriction, url, options, canWrite, onChanged, onRemove }: {
  restriction: HierRestriction;
  url: string;
  options: CatalogueOption[];
  canWrite: boolean;
  onChanged: () => Promise<void> | void;
  onRemove: () => void;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const [foodId, setFoodId] = useState(restriction.nutrition_library_item_id);
  const save = useAutosave<number>(
    (id) => apiFetch(url, { method: 'PUT', body: JSON.stringify({ nutrition_library_item_id: id }) }),
    onChanged,
    (err) => toast(err?.message ?? t('nutrition_plan_templates.error_generic')),
  );
  useEffect(() => {
    if (!save.dirty) setFoodId(restriction.nutrition_library_item_id);
  }, [restriction]);

  return (
    <EntryCard
      identity={<FoodLink id={restriction.nutrition_library_item_id} name={restriction.item_name} imageUrl={restriction.item_image_url} nameStyle={{ fontSize: 13.5, fontWeight: 500 }} />}
      summary={restriction.item_category}
      canWrite={canWrite}
      status={<AutosaveStatus state={save.state} onRetry={save.retry} t={t} />}
      removeLabel={t('nutrition_plan_templates.tree_remove_restriction')}
      onRemove={onRemove}
    >
      <CataloguePicker
        value={foodId}
        options={options}
        // A food the library no longer offers still reads.
        current={{ id: restriction.nutrition_library_item_id, name: restriction.item_name, imageUrl: restriction.item_image_url ?? null }}
        placeholder={t('nutrition_plan_templates.tree_pick_restriction_item')}
        onChange={(id) => { setFoodId(id); save.persist(id); }}
      />
    </EntryCard>
  );
}

/* ---- GoalsSection ---- */

/** The picker works on numeric ids and a goal is named by its slug, so an option's id is its place in the list. */
const goalOptionId = (options: GoalOption[], slug: string): number | null => {
  const index = options.findIndex((o) => o.slug === slug);
  return index < 0 ? null : index + 1;
};
const goalCatalogueOptions = (options: GoalOption[]): CatalogueOption[] =>
  options.map((o, i) => ({ id: i + 1, name: o.name, imageUrl: o.image_thumbnail_url ?? o.image_url ?? null }));

function GoalsSection({
  templateId, apiBase, goals, canWrite, onChanged,
}: {
  templateId: number;
  apiBase: string;
  goals: HierGoal[];
  canWrite: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const [addSlug, setAddSlug] = useState('');
  const [adding, setAdding] = useState(false);
  const [removingId, setRemovingId] = useState<number | null>(null);

  const base = `${apiBase}/${templateId}/goals`;

  // #4671: the selector's options come from the Nutrition Goals catalogue of the router serving this tree.
  const [goalOptions, setGoalOptions] = useState<GoalOption[]>([]);
  useEffect(() => {
    if (!canWrite) return;
    apiFetch<{ goals: GoalOption[] }>(`${apiBase}/goal-options`)
      .then((data) => setGoalOptions(Array.isArray(data?.goals) ? data.goals : []))
      .catch(() => setGoalOptions([]));
  }, [apiFetch, apiBase, canWrite]);

  async function addGoal() {
    if (!addSlug) { toast(t('nutrition_plan_templates.tree_goal_required')); return; }
    setAdding(true);
    try {
      // #4698: the name is all a goal needs; the rest is set on its own card once added.
      await apiFetch(base, {
        method: 'POST',
        body: JSON.stringify({ item_name: addSlug, frequency: DEFAULT_NUTRITION_FREQUENCY }),
      });
      setAddSlug('');
      await onChanged();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally { setAdding(false); }
  }

  async function removeGoal() {
    if (removingId == null) return;
    try {
      await apiFetch(`${base}/${removingId}`, { method: 'DELETE' });
      setRemovingId(null);
      await onChanged();
    } catch (err: any) {
      setRemovingId(null);
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    }
  }

  return (
    <div style={sectionStyle}>
      <h3 style={sectionHeaderStyle}>{t('nutrition_plan_templates.tree_section_goals')}</h3>
      {goals.length === 0 && (
        <p style={{ color: mutedTextColor, fontSize: 13, margin: '0 0 8px' }}>{t('nutrition_plan_templates.tree_no_goals')}</p>
      )}
      <SortableEntries entries={goals} reorderUrl={`${base}/reorder`} canWrite={canWrite} onChanged={onChanged}>
        {(g) => (
          <GoalEntry
            goal={g}
            url={`${base}/${g.id}`}
            goalOptions={goalOptions}
            canWrite={canWrite}
            onChanged={onChanged}
            onRemove={() => setRemovingId(g.id)}
          />
        )}
      </SortableEntries>
      {canWrite && (
        <CatalogueAddRow
          label={t('nutrition_plan_templates.tree_add_goal')}
          adding={adding}
          onAdd={addGoal}
          picker={(
            <CataloguePicker
              value={goalOptionId(goalOptions, addSlug)}
              options={goalCatalogueOptions(goalOptions)}
              placeholder={t('nutrition_plan_templates.tree_pick_goal')}
              onChange={(id) => setAddSlug(goalOptions[id - 1].slug)}
            />
          )}
        />
      )}
      <ConfirmDialog
        open={removingId !== null}
        message={t('nutrition_plan_templates.tree_confirm_remove_goal')}
        confirmLabel={t('nutrition_plan_templates.tree_remove_goal')}
        cancelLabel={t('nutrition_plan_templates.cancel')}
        onConfirm={removeGoal}
        onCancel={() => setRemovingId(null)}
      />
    </div>
  );
}

/** One goal's editable fields, as the inputs hold them. */
interface GoalDraft { slug: string; qty: string; unit: string; frequency: string }

const goalDraft = (g: HierGoal): GoalDraft => ({
  slug: g.item_name,
  qty: g.quantity != null ? String(Number(g.quantity)) : '',
  unit: g.unit ?? '',
  frequency: g.frequency,
});

function GoalEntry({ goal, url, goalOptions, canWrite, onChanged, onRemove }: {
  goal: HierGoal;
  url: string;
  goalOptions: GoalOption[];
  canWrite: boolean;
  onChanged: () => Promise<void> | void;
  onRemove: () => void;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<GoalDraft>(() => goalDraft(goal));
  const save = useAutosave<GoalDraft>(
    (d) => apiFetch(url, {
      method: 'PUT',
      body: JSON.stringify({
        // Sent only when changed: a value older than the catalogue (#4671) is readable, not re-writable.
        item_name: d.slug !== goal.item_name ? d.slug : undefined,
        quantity: d.qty ? parseFloat(d.qty) : null,
        unit: d.unit.trim() || null,
        frequency: d.frequency,
      }),
    }),
    onChanged,
    (err) => toast(err?.message ?? t('nutrition_plan_templates.error_generic')),
  );
  useEffect(() => {
    if (!save.dirty) setDraft(goalDraft(goal)); // a refetch never overwrites an edit not yet acknowledged
  }, [goal]);

  const label = goal.goal_name
    || t(`nutrition_plan_templates.tree_goal_name_${goal.item_name}`, { defaultValue: goal.item_name });

  function persist(next: GoalDraft) {
    setDraft(next);
    save.persist(next);
  }

  function commitText() {
    const stored = goalDraft(goal);
    if (draft.qty === stored.qty && draft.unit === stored.unit && !save.dirty) return;
    save.persist(draft);
  }

  const image = goalImageTarget(goal, label);
  return (
    <EntryCard
      identity={(
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <NutritionGoalThumbnail goal={image} size={TREE_AVATAR_SIZE} />
          <span style={{ fontSize: 13.5, fontWeight: 500 }}>{label}</span>
        </span>
      )}
      summary={planGoalDetail({
        quantity: goal.quantity != null ? Number(goal.quantity) : null,
        unit: goal.unit,
        frequency: nutritionFrequencyLabel(t, goal.frequency),
      })}
      canWrite={canWrite}
      status={<AutosaveStatus state={save.state} onRetry={save.retry} t={t} />}
      removeLabel={t('nutrition_plan_templates.tree_remove_goal')}
      onRemove={onRemove}
    >
      <div style={ITEM_ROW_STYLE}>
        <div style={{ flex: '0 1 240px', minWidth: 0 }}>
          <span style={microLabel}>{t('nutrition_plan_templates.tree_goal_item_name')}</span>
          <CataloguePicker
            value={goalOptionId(goalOptions, draft.slug) ?? 0}
            options={goalCatalogueOptions(goalOptions)}
            // Id 0: a stored goal the catalogue does not offer still reads.
            current={goalOptionId(goalOptions, draft.slug) === null
              ? { id: 0, name: label, imageUrl: image.image_thumbnail_url ?? image.image_url } : null}
            placeholder={t('nutrition_plan_templates.tree_pick_goal')}
            onChange={(id) => persist({ ...draft, slug: id === 0 ? goal.item_name : goalOptions[id - 1].slug })}
          />
        </div>
        <div style={ITEM_QTY_COL}>
          <span style={microLabel}>{t('nutrition_plan_templates.tree_goal_quantity')}</span>
          <input
            type="number" min="0" step="0.1"
            aria-label={t('nutrition_plan_templates.tree_goal_quantity')}
            value={draft.qty}
            onChange={(e) => { setDraft({ ...draft, qty: e.target.value }); save.markDirty(); }}
            onBlur={commitText}
            onKeyDown={(e) => { if (e.key === 'Enter') commitText(); }}
            style={{ ...microSelect, width: '100%', boxSizing: 'border-box' as const }}
          />
        </div>
        <div style={ITEM_UNIT_COL}>
          <span style={microLabel}>{t('nutrition_plan_templates.tree_goal_unit')}</span>
          <input
            aria-label={t('nutrition_plan_templates.tree_goal_unit')}
            value={draft.unit}
            onChange={(e) => { setDraft({ ...draft, unit: e.target.value }); save.markDirty(); }}
            onBlur={commitText}
            onKeyDown={(e) => { if (e.key === 'Enter') commitText(); }}
            style={{ ...microSelect, width: '100%', boxSizing: 'border-box' as const }}
          />
        </div>
        <div>
          <span style={microLabel}>{t('nutrition_plan_templates.tree_goal_frequency')}</span>
          <FrequencySelect value={draft.frequency} onChange={(frequency) => persist({ ...draft, frequency })} />
        </div>
      </div>
    </EntryCard>
  );
}

const selectStyle: React.CSSProperties = { ...inputControlColors, padding: '7px 10px', fontSize: 14 };
const microLabel: React.CSSProperties = { display: 'block', fontSize: 11, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 3 };
const microSelect: React.CSSProperties = { ...inputControlColors, padding: '5px 8px', fontSize: 13 };
const sectionStyle: React.CSSProperties = { marginTop: 20, borderTop: `1px solid ${separatorColor}`, paddingTop: 14 };
const sectionHeaderStyle: React.CSSProperties = { margin: '0 0 10px', fontSize: 13.5, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: 0.5 };
const entryCardStyle: React.CSSProperties = { background: cardBackgroundColor, border: `1px solid ${separatorColor}`, borderRadius: 6, marginBottom: 6 };
const entryToggleStyle: React.CSSProperties = { background: 'none', border: 'none', padding: '4px 2px', cursor: 'pointer', color: mutedTextColor, fontSize: 11, lineHeight: 1 };
const removeBtnStyle: React.CSSProperties = { background: 'none', border: 'none', cursor: 'pointer', color: mutedTextColor, fontSize: 18, padding: '0 4px', marginLeft: 'auto', lineHeight: 1, fontWeight: 300 };
const retryLinkStyle: React.CSSProperties = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'inherit', textDecoration: 'underline', fontSize: 'inherit' };
