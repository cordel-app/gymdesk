import { Tx } from '../infra/db';
import { BASE_LOCALE, SupportedLocale, TRANSLATABLE_LOCALES, isSupportedLocale } from '../infra/locale';
import { localeLiteral } from './nameTranslations';
import {
  COMMUNICATION_MESSAGE_MAX, COMMUNICATION_TITLE_MAX, CommunicationIcon, isCommunicationIcon,
} from './staffCommunication';

/**
 * #3801: a gym's Default Welcome Message — the icon, title and body Home →
 * Welcome Member opens pre-filled with. The one place it is judged and read.
 *
 * `gyms.welcome_message_icon/_title/_body` hold the icon and the base-locale
 * text (migration 523); every other locale is one row of
 * `gym_welcome_message_translations`. #967's rules, per field: a locale with no
 * (or a blank) value falls back to the base text, a write that omits
 * `translations` keeps the stored rows, an explicit `{}` clears them, and a
 * locale whose title and body are both blank loses its row. The limits are the
 * staff communication's own, since the default is a draft of one.
 */
const TABLE = 'gym_welcome_message_translations';

export interface WelcomeMessageTranslation { title: string | null; body: string | null }

export interface GymWelcomeMessageInput {
  icon?: CommunicationIcon | null;
  title?: string | null;
  body?: string | null;
  translations?: Record<string, WelcomeMessageTranslation>;
}

export type WelcomeMessageParse = { ok: true; value: GymWelcomeMessageInput } | { ok: false; error: string };

function parseText(value: unknown, field: string, max: number): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: `${field} must be a string` };
  const trimmed = value.trim();
  if (trimmed.length > max) return { ok: false, error: `${field} must be at most ${max} characters` };
  return { ok: true, value: trimmed || null };
}

/** A `PUT` body: every field absent keeps, `null`/`''` clears, anything else is a 400. */
export function parseGymWelcomeMessageInput(body: unknown): WelcomeMessageParse {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'body must be an object' };
  }
  const b = body as Record<string, unknown>;
  const out: GymWelcomeMessageInput = {};

  if ('icon' in b) {
    if (b.icon === null || b.icon === undefined || b.icon === '') out.icon = null;
    else if (isCommunicationIcon(b.icon)) out.icon = b.icon;
    else return { ok: false, error: 'icon is not a supported communication icon' };
  }
  if ('title' in b) {
    const p = parseText(b.title, 'title', COMMUNICATION_TITLE_MAX);
    if (!p.ok) return p;
    out.title = p.value;
  }
  if ('body' in b) {
    const p = parseText(b.body, 'body', COMMUNICATION_MESSAGE_MAX);
    if (!p.ok) return p;
    out.body = p.value;
  }
  if ('translations' in b) {
    const value = b.translations;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, error: 'translations must be an object keyed by locale' };
    }
    const found = new Map<string, WelcomeMessageTranslation>();
    for (const [locale, entry] of Object.entries(value as Record<string, unknown>)) {
      if (!isSupportedLocale(locale)) return { ok: false, error: `translations contains an unsupported locale: ${locale}` };
      if (locale.toLowerCase() === BASE_LOCALE) {
        return { ok: false, error: `translations must not contain the base locale '${BASE_LOCALE}' — use title and body` };
      }
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, error: `translations.${locale} must be an object with title and body` };
      }
      const e = entry as Record<string, unknown>;
      const title = parseText(e.title, `translations.${locale}.title`, COMMUNICATION_TITLE_MAX);
      if (!title.ok) return title;
      const text = parseText(e.body, `translations.${locale}.body`, COMMUNICATION_MESSAGE_MAX);
      if (!text.ok) return text;
      // The key kept is the allowlist's own element, never the request's string.
      const key = TRANSLATABLE_LOCALES.find((candidate) => candidate === locale.toLowerCase());
      if (key && (title.value || text.value)) found.set(key, { title: title.value, body: text.value });
    }
    const translations: Record<string, WelcomeMessageTranslation> = {};
    for (const l of TRANSLATABLE_LOCALES) {
      const entry = found.get(l);
      if (entry) translations[l] = entry;
    }
    out.translations = translations;
  }
  return { ok: true, value: out };
}

/** The stored translations as `{ locale: { title, body } }`, `NULL` when there are none. */
export function welcomeMessageTranslationsSql(gymAlias: string): string {
  return `(SELECT JSON_OBJECTAGG(gwmt.locale, JSON_OBJECT('title', gwmt.title, 'body', gwmt.body))
            FROM ${TABLE} gwmt WHERE gwmt.gym_id = ${gymAlias}.id) AS welcome_message_translations`;
}

/** `display_title` / `display_body` in `locale`, each falling back to the base text on its own. */
export function welcomeMessageDisplaySql(gymAlias: string, locale: SupportedLocale): string {
  const literal = localeLiteral(locale);
  if (!literal) {
    return `${gymAlias}.welcome_message_title AS display_title, ${gymAlias}.welcome_message_body AS display_body`;
  }
  const pick = (col: 'title' | 'body') => `(SELECT NULLIF(TRIM(gwmd.${col}), '') FROM ${TABLE} gwmd
            WHERE gwmd.gym_id = ${gymAlias}.id AND gwmd.locale = ${literal})`;
  return `COALESCE(${pick('title')}, ${gymAlias}.welcome_message_title) AS display_title,
          COALESCE(${pick('body')}, ${gymAlias}.welcome_message_body) AS display_body`;
}

/** The aggregate (a string or `NULL`) as the `{}` the API reports. */
export function normalizeWelcomeMessageTranslations(value: unknown): Record<string, WelcomeMessageTranslation> {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { v = null; }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, WelcomeMessageTranslation> = {};
  for (const [locale, entry] of Object.entries(v as Record<string, any>)) {
    out[locale] = { title: entry?.title ?? null, body: entry?.body ?? null };
  }
  return out;
}

/** A stored icon the API no longer offers reads as none rather than as an unknown id. */
export function storedWelcomeIcon(value: unknown): CommunicationIcon | null {
  return isCommunicationIcon(value) ? value : null;
}

/** Replace every translation of one gym's default, inside the caller's transaction. */
export async function replaceWelcomeMessageTranslations(
  tx: Tx, gymId: string, translations: Record<string, WelcomeMessageTranslation>,
): Promise<void> {
  await tx.query(`DELETE FROM ${TABLE} WHERE gym_id = ?`, [gymId]);
  const kept = TRANSLATABLE_LOCALES.filter((l) => translations[l]);
  if (kept.length === 0) return;
  await tx.query(
    `INSERT INTO ${TABLE} (gym_id, locale, title, body) VALUES ${kept.map(() => '(?, ?, ?, ?)').join(', ')}`,
    kept.flatMap((l) => [gymId, l, translations[l].title, translations[l].body]),
  );
}
