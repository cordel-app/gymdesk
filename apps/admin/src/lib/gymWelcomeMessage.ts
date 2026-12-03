import type { CommunicationIconId } from '@/components/communicationIcons';

/**
 * #3801: the Default Welcome Message as Settings → Gym Settings edits it. The
 * API (`api/src/domain/gymWelcomeMessage.ts`) judges every value again; this
 * module only shapes the form and its payload.
 */
export interface WelcomeTranslation { title: string | null; body: string | null }

export interface GymWelcomeMessage {
  icon: CommunicationIconId | null;
  title: string | null;
  body: string | null;
  translations: Record<string, WelcomeTranslation>;
}

export interface WelcomeMessageForm {
  icon: CommunicationIconId | null;
  title: string;
  body: string;
  /** Per field, `{ locale: text }` — the shape the shared translations modal edits. */
  titleTranslations: Record<string, string>;
  bodyTranslations: Record<string, string>;
}

export function welcomeMessageForm(saved: GymWelcomeMessage): WelcomeMessageForm {
  const titleTranslations: Record<string, string> = {};
  const bodyTranslations: Record<string, string> = {};
  for (const [locale, t] of Object.entries(saved.translations ?? {})) {
    if (t.title) titleTranslations[locale] = t.title;
    if (t.body) bodyTranslations[locale] = t.body;
  }
  return { icon: saved.icon, title: saved.title ?? '', body: saved.body ?? '', titleTranslations, bodyTranslations };
}

/** The `PUT` body: every field named, so the saved default is exactly the form. */
export function welcomeMessagePayload(form: WelcomeMessageForm) {
  const locales = new Set([...Object.keys(form.titleTranslations), ...Object.keys(form.bodyTranslations)]);
  const translations: Record<string, WelcomeTranslation> = {};
  for (const locale of locales) {
    const title = form.titleTranslations[locale]?.trim() || null;
    const body = form.bodyTranslations[locale]?.trim() || null;
    if (title || body) translations[locale] = { title, body };
  }
  return {
    icon: form.icon,
    title: form.title.trim() || null,
    body: form.body.trim() || null,
    translations,
  };
}

type WelcomeField = 'title' | 'body';

/**
 * #3829: what the globe's dialog edits for one field — every system language,
 * the base locale's value being the field itself (#2300's pattern, as the
 * Exercise dialog does), the others its translations.
 */
export function welcomeFieldTranslationValues(
  form: WelcomeMessageForm, field: WelcomeField, baseLocale: string,
): Record<string, string> {
  const translations = field === 'title' ? form.titleTranslations : form.bodyTranslations;
  const out: Record<string, string> = { [baseLocale]: form[field] };
  for (const [locale, value] of Object.entries(translations)) if (locale !== baseLocale) out[locale] = value;
  return out;
}

/** The dialog's Apply: the base locale writes the field, every other locale its translation. */
export function applyWelcomeFieldTranslations(
  form: WelcomeMessageForm, field: WelcomeField, baseLocale: string, values: Record<string, string>,
): WelcomeMessageForm {
  const translations: Record<string, string> = {};
  for (const [locale, value] of Object.entries(values)) if (locale !== baseLocale) translations[locale] = value;
  const base = values[baseLocale] ?? form[field];
  return field === 'title'
    ? { ...form, title: base, titleTranslations: translations }
    : { ...form, body: base, bodyTranslations: translations };
}
