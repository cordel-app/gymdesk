// #3801 — the Default Welcome Message form: what Settings → Gym Settings submits.
import { describe, expect, it } from 'vitest';
import {
  applyWelcomeFieldTranslations, welcomeFieldTranslationValues, welcomeMessageForm, welcomeMessagePayload,
} from '@/lib/gymWelcomeMessage';

describe('welcomeMessageForm / welcomeMessagePayload', () => {
  it('splits stored translations per field and submits them back together', () => {
    const form = welcomeMessageForm({
      icon: 'dumbbell', title: 'Welcome!', body: 'Hi',
      translations: { es: { title: '¡Bienvenido!', body: null }, ca: { title: null, body: 'Hola' } },
    });
    expect(form.titleTranslations).toEqual({ es: '¡Bienvenido!' });
    expect(form.bodyTranslations).toEqual({ ca: 'Hola' });
    expect(welcomeMessagePayload(form)).toEqual({
      icon: 'dumbbell', title: 'Welcome!', body: 'Hi',
      translations: { es: { title: '¡Bienvenido!', body: null }, ca: { title: null, body: 'Hola' } },
    });
  });

  it('a blank default is no default: no icon, nulls and no translations', () => {
    const form = welcomeMessageForm({ icon: null, title: null, body: null, translations: {} });
    expect(welcomeMessagePayload({ ...form, title: '   ', titleTranslations: { es: '  ' } }))
      .toEqual({ icon: null, title: null, body: null, translations: {} });
  });
});

// #3829 — the globe dialog shows every system language, the base one included.
describe('welcome message translations dialog', () => {
  const saved = {
    icon: null, title: 'Welcome!', body: 'Hi',
    translations: { es: { title: '¡Bienvenido!', body: null } },
  } as const;

  it('offers English, Spanish and Catalan, English being the field itself', () => {
    const form = welcomeMessageForm({ ...saved, translations: { ...saved.translations } });
    expect(welcomeFieldTranslationValues(form, 'title', 'en')).toEqual({ en: 'Welcome!', es: '¡Bienvenido!' });
    expect(welcomeFieldTranslationValues(form, 'body', 'en')).toEqual({ en: 'Hi' });
  });

  it('applying writes the base value to the field and saves all three languages', () => {
    const form = welcomeMessageForm({ ...saved, translations: { ...saved.translations } });
    const title = applyWelcomeFieldTranslations(form, 'title', 'en', { en: 'Hello!', es: '¡Hola!', ca: 'Hola!' });
    const both = applyWelcomeFieldTranslations(title, 'body', 'en', { en: 'Hi there', es: 'Buenas', ca: 'Bon dia' });
    expect(welcomeMessagePayload(both)).toEqual({
      icon: null, title: 'Hello!', body: 'Hi there',
      translations: { es: { title: '¡Hola!', body: 'Buenas' }, ca: { title: 'Hola!', body: 'Bon dia' } },
    });
  });
});
