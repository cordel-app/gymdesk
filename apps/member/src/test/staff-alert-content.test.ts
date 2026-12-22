import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { readFileSync } from 'fs';
import { join } from 'path';
import { AlertTitleLine, AlertTypeLabel, type StaffAlertSource } from '@/components/StaffAlertContent';

// #4536 stage 2 — a Staff booking alert reads as a message from the staff
// member who acted, wherever the Members App shows it. The Alerts page did
// since #4602; the Home page's Alerts card, the alert a member sees first,
// printed the bare type label behind a warning sign, so it named nobody, drew
// no calendar icon and opened no event.

const SRC = join(__dirname, '..');
const en = JSON.parse(readFileSync(join(SRC, '..', 'locales', 'base', 'en.json'), 'utf-8'));
const home = readFileSync(join(SRC, 'app', '[locale]', 'page.tsx'), 'utf-8');

function render(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'en', messages: en, timeZone: 'UTC', children: node }),
  );
}

const added: StaffAlertSource = {
  type: 'staff_booking_added',
  payload: { title: 'Yoga', sender_first_name: 'Laura', icon: 'calendar' },
};

describe('A Staff booking alert reads as a message from the staff member', () => {
  it('is labelled Message from <name>', () => {
    const html = render(createElement(AlertTypeLabel, { alert: added }));
    expect(html).toContain('Message from');
    expect(html).toContain('<strong');
    expect(html).toContain('Laura');
  });

  it('says what staff did with the event name, behind the calendar message icon', () => {
    const html = render(createElement(AlertTitleLine, { alert: added }));
    expect(html).toContain('Laura enrolled you in Yoga');
    expect(html).toContain('data-alert-message-icon="calendar"');
  });

  it('words a removal and a cancellation as their own sentences', () => {
    const cancelled = render(createElement(AlertTitleLine, {
      alert: { ...added, type: 'staff_booking_cancelled' },
    }));
    expect(cancelled).toContain('Laura cancelled Yoga');
  });

  it('falls back to the anonymous sentence when the payload names nobody', () => {
    const html = render(createElement(AlertTitleLine, {
      alert: { type: 'staff_booking_added', payload: { title: 'Yoga', icon: 'calendar' } },
    }));
    expect(html).toContain('You were enrolled in Yoga');
    const label = render(createElement(AlertTypeLabel, {
      alert: { type: 'staff_booking_added', payload: { title: 'Yoga' } },
    }));
    expect(label).not.toContain('Message from');
  });

  it('leaves an Auto alert as its plain title, with no message icon', () => {
    const html = render(createElement(AlertTitleLine, {
      alert: { type: 'waitlist_removed', payload: { title: 'Yoga', icon: 'calendar' } },
    }));
    expect(html).toContain('Yoga');
    expect(html).not.toContain('data-alert-message-icon');
  });
});

describe('The Home Alerts card draws a Staff alert the same way (#4536 stage 2)', () => {
  it('uses the shared label, title line, sender thumbnail and event link', () => {
    expect(home).toContain('<AlertTypeLabel alert={alert} />');
    expect(home).toContain('<AlertTitleLine alert={alert} />');
    expect(home).toContain('<AlertSenderIcon category="staff"');
    expect(home).toMatch(/alertEventPath\(locale, alert\)/);
    expect(home).toContain("t('notifications.category_staff')");
  });
});
