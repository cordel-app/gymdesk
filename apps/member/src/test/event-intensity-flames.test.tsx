// #4879: what a member sees of an event's intensity on a booking card and in its detail.
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import { BookingCardSummary } from '@/components/BookingCard';
import { BookingDetailDialog } from '@/components/BookingDetailDialog';
import { IntensityFlames } from '@/components/IntensityFlames';

const html = (el: ReactElement, locale = 'en', messages: object = en) =>
  renderToStaticMarkup(createElement(NextIntlClientProvider, { locale, messages: messages as any, timeZone: 'UTC', children: el }));
const lit = (s: string) => s.split('data-flame="on"').length - 1;
const unlit = (s: string) => s.split('data-flame="off"').length - 1;

describe('IntensityFlames', () => {
  it.each([1, 2, 3, 4, 5])('fills %i of five flames and names the exact value', (level) => {
    const out = html(<IntensityFlames level={level} label={`Intensity ${level} of 5`} />);
    expect([lit(out), unlit(out)]).toEqual([level, 5 - level]);
    expect(out).toContain(`aria-label="Intensity ${level} of 5"`);
    expect(out).toContain(`title="Intensity ${level} of 5"`);
  });

  it.each([null, undefined, '', 0, 6, 2.5])('draws nothing for %s', (level) => {
    expect(html(<IntensityFlames level={level} label="x" />)).toBe('');
  });
});

describe('My Bookings', () => {
  const card = (intensity: number | null) => (
    <BookingCardSummary timeLabel="10:00" name="Spin" meta={{ center: 'Main', intensity }} />
  );

  it('the card shows the flames, labelled in the member language', () => {
    expect(lit(html(card(3)))).toBe(3);
    expect(html(card(3), 'es', es)).toContain('aria-label="Intensidad 3 de 5"');
  });

  it('the card shows nothing for an event with no intensity', () => {
    expect(html(card(null))).not.toContain('data-intensity');
  });

  it('the booking detail shows the flames beside the value', () => {
    const out = html(<BookingDetailDialog booking={{ title: 'Spin', whenLabel: 'Today', intensity_level: 4 }} onClose={() => {}} />);
    expect(lit(out)).toBe(4);
    expect(out).toContain('Intensity:');
    expect(out).toContain('aria-label="Intensity 4 of 5"');
  });
});
