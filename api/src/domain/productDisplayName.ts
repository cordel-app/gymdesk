/**
 * #4397 stage 2 — the one rule a Product's Name and Description are shown by when the base
 * (English) column may be empty (the owner's Option A: a Product created in Spanish keeps English
 * empty, and no language's text is ever copied into another). #4362's rule for Membership Plans
 * (`domain/planDisplayName.ts`), one catalogue over:
 *
 *   1. the viewer's language (applied afterwards, per request, by `localizeCatalogueNames()` and
 *      the billing document line names, #4176),
 *   2. English, the entity's own column,
 *   3. the first translation that holds a value, in alphabetical order of its locale.
 *
 * Steps 2 and 3 are the Product's *fallback name*: every reader projects `productNameSql()` /
 * `productDescriptionSql()` in place of the bare `products.name` / `description`, and every writer
 * that freezes a Product's name onto a snapshot or a line freezes that fallback, so a Product with
 * no English name is never shown or stored blank. An edit surface (the rows the Admin's form is
 * seeded from) keeps the raw column, so an edit never writes a fallback into English.
 *
 * Pure. Nothing is stored here.
 */
import { planDisplayName, planFallbackName, translatedFallbackSql, type PlanTranslatedValues } from './planDisplayName';

/** English (`base`), else the first translation holding a value, by locale; `null` with none. */
export function productFallbackName(base: unknown, translations: PlanTranslatedValues): string | null {
  return planFallbackName(base, translations);
}

/** The viewer's language, else `productFallbackName()`. */
export function productDisplayName(
  base: unknown, translations: PlanTranslatedValues, locale: string | null | undefined,
): string | null {
  return planDisplayName(base, translations, locale);
}

/** A Product's fallback name, for `products <alias>`: `''` with no name in any language, NULL with no row. */
export function productNameSql(alias = 'p'): string {
  return translatedFallbackSql(alias, 'name', 'product_translations', 'product_id');
}

/** A Product's fallback description, for `products <alias>`; NULL when none. */
export function productDescriptionSql(alias = 'p'): string {
  return translatedFallbackSql(alias, 'description', 'product_translations', 'product_id');
}

/**
 * The name a snapshot or engine line is written with for `products <alias>`: the fallback name,
 * else (a System item with none in any language) its Charge Type's name, else `Product #<id>`.
 * The one spelling of what `COALESCE(gc.name, ct.name, CONCAT('Product #', gc.id))` said before.
 */
export function productItemNameSql(alias = 'gc', chargeTypeAlias = 'ct'): string {
  return `COALESCE(NULLIF(${productNameSql(alias)}, ''), ${chargeTypeAlias}.name, CONCAT('Product #', ${alias}.id))`;
}
