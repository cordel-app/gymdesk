/**
 * #4176 — the names a billing document (Receipt, Simplified Invoice, Full Invoice) prints for its
 * Plan and Product lines, in the document's language. The I/O half of
 * `domain/documentLineNames.ts`: it gathers each line's names in every language and asks that one
 * rule, line by line, so one line's missing translation never moves another line.
 *
 * - A line with a `product_id` is that Product's: its base name is the name the line was written
 *   with (the base-locale value), its other languages `product_translations`.
 * - A Membership Fee line names its Plan: the plan snapshot of the event's Product Set whose frozen
 *   name (#3985: `plan_snapshots.plan_name` + `plan_snapshot_translations`; a snapshot that froze
 *   none, the live Plan and `membership_plan_translations`) is the name the line was written with.
 * - Any other line, or one with no match, keeps the name it was written with.
 *
 * Read-only; nothing is stored, so the line keeps its own `item_name`.
 */
import type { Tx } from '../infra/db';
import { BASE_LOCALE, SUPPORTED_LOCALES } from '../infra/locale';
import { documentLineName } from '../domain/documentLineNames';
import { planFallbackName } from '../domain/planDisplayName';

export interface DocumentLineRow {
  kind: string | null;
  product_id: number | null;
  item_name: string;
}

type Names = Record<string, string>;

function addName(map: Names, locale: string, name: unknown): void {
  if (typeof name === 'string' && name.trim() && !(locale in map)) map[locale] = name;
}

export async function localizeDocumentLineNames(
  exec: Tx, gymId: string, eventId: number, rows: readonly DocumentLineRow[], locale: string | null | undefined,
): Promise<string[]> {
  if (!locale || rows.length === 0) return rows.map((r) => r.item_name);

  const productIds = [...new Set(rows.map((r) => Number(r.product_id)).filter((id) => Number.isInteger(id) && id > 0))];
  const productNames = new Map<number, Names>();
  if (productIds.length > 0) {
    const { rows: tr } = await exec.query<any>(
      `SELECT pt.product_id, pt.locale, pt.name
         FROM product_translations pt JOIN products p ON p.id = pt.product_id AND p.gym_id = ?
        WHERE pt.product_id IN (${productIds.map(() => '?').join(',')})`,
      [gymId, ...productIds]);
    for (const t of tr) {
      const m = productNames.get(Number(t.product_id)) ?? {};
      addName(m, t.locale, t.name);
      productNames.set(Number(t.product_id), m);
    }
  }

  const planNames: { base: string; names: Names }[] = [];
  if (rows.some((r) => r.kind === 'membership_fee')) {
    const { rows: snaps } = await exec.query<any>(
      `SELECT s.id, s.plan_name, mp.id AS membership_plan_id, mp.name AS live_name
         FROM billing_events be
         JOIN product_set_plan_snapshots psj ON psj.product_set_id = be.product_set_id
         JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id AND s.gym_id = be.gym_id
         LEFT JOIN membership_plans mp ON mp.id = s.membership_plan_id AND mp.gym_id = be.gym_id
        WHERE be.id = ? AND be.gym_id = ?
        ORDER BY psj.id`,
      [eventId, gymId]);
    const frozenIds = snaps.filter((s: any) => s.plan_name != null).map((s: any) => Number(s.id));
    const liveIds = [...new Set(snaps.filter((s: any) => s.plan_name == null && s.membership_plan_id != null)
      .map((s: any) => Number(s.membership_plan_id)))];
    const frozen = new Map<number, Names>();
    if (frozenIds.length > 0) {
      const { rows: tr } = await exec.query<any>(
        `SELECT plan_snapshot_id AS id, locale, name FROM plan_snapshot_translations
          WHERE gym_id = ? AND plan_snapshot_id IN (${frozenIds.map(() => '?').join(',')})`,
        [gymId, ...frozenIds]);
      for (const t of tr) {
        const m = frozen.get(Number(t.id)) ?? {};
        addName(m, t.locale, t.name);
        frozen.set(Number(t.id), m);
      }
    }
    const live = new Map<number, Names>();
    if (liveIds.length > 0) {
      const { rows: tr } = await exec.query<any>(
        `SELECT membership_plan_id AS id, locale, name FROM membership_plan_translations
          WHERE membership_plan_id IN (${liveIds.map(() => '?').join(',')})`,
        liveIds);
      for (const t of tr) {
        const m = live.get(Number(t.id)) ?? {};
        addName(m, t.locale, t.name);
        live.set(Number(t.id), m);
      }
    }
    for (const s of snaps) {
      // #4362 stage 2: the line was written with the plan's fallback name (English, else the first
      // language alphabetically), so that is the string it is matched by.
      if (s.plan_name != null) {
        const names = frozen.get(Number(s.id)) ?? {};
        planNames.push({ base: planFallbackName(s.plan_name, names) ?? s.plan_name, names });
      } else if (s.live_name != null) {
        const names = live.get(Number(s.membership_plan_id)) ?? {};
        planNames.push({ base: planFallbackName(s.live_name, names) ?? s.live_name, names });
      }
    }
  }

  return rows.map((r) => {
    let translations: Names | undefined;
    if (r.product_id != null) translations = productNames.get(Number(r.product_id));
    else if (r.kind === 'membership_fee') translations = planNames.find((p) => p.base === r.item_name)?.names;
    if (!translations) return r.item_name;
    // The line's own name is its base-locale value; a translation row for that locale never replaces it.
    const names: Names = { ...translations, [BASE_LOCALE]: r.item_name };
    return documentLineName(names, locale, SUPPORTED_LOCALES) ?? r.item_name;
  });
}
