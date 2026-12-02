// #3801 — the Default Welcome Message form: what Settings → Gym Settings submits.
import { describe, expect, it } from 'vitest';
import { welcomeMessageForm, welcomeMessagePayload } from '@/lib/gymWelcomeMessage';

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
