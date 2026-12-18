import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// #4373 — the Calendar event boxes of both apps wear the trainer, space and
// Professional Services icons of the Members App's My Next Bookings. Source
// assertions in the API suite, because CI runs `npm test` in `api/` only.
const repo = join(__dirname, '../../..');
const read = (p: string) => readFileSync(join(repo, p), 'utf8');

const adminIcons = read('apps/admin/src/components/ActivityMetaIcon.tsx');
const memberIcons = read('apps/member/src/components/ActivityMetaIcon.tsx');
const adminPage = read('apps/admin/src/app/[locale]/calendar/page.tsx');
const memberPage = read('apps/member/src/app/[locale]/calendar/page.tsx');

/** The JSX of one entry of an icon file's `PATHS` map, whitespace-normalised. */
function iconPaths(source: string, name: string): string {
  const match = source.match(new RegExp(`\\n  ${name}: \\(([\\s\\S]*?)\\n  \\),`));
  expect(match, name).not.toBeNull();
  return match![1]!.replace(/\s+/g, ' ').trim();
}

describe('The icons are the My Next Bookings ones in both apps', () => {
  it.each(['trainer', 'space', 'service'])('%s is drawn identically', (name) => {
    expect(iconPaths(adminIcons, name)).toBe(iconPaths(memberIcons, name));
  });
});

describe('Admin calendar event box', () => {
  it('draws the trainer and space through the meta items, each with its icon', () => {
    expect(adminPage).toContain('calendarEventMetaItems(meta)');
    expect(adminPage).toContain('<ActivityMetaIcon name={item.icon}');
  });

  it('marks a Professional Service event with the briefcase, in every view', () => {
    expect(adminPage).toContain('<ActivityMetaIcon name="service"');
    expect(adminPage).toContain('{hasServices && <ServiceIcon');
    const serviceLine = adminPage.split('serviceLines.map(')[1]!.slice(0, 400);
    expect(serviceLine).toContain('<ServiceIcon');
  });
});

describe('Members App calendar event box', () => {
  it('draws the trainer and space through the meta items, each with its icon', () => {
    expect(memberPage).toContain('memberEventMetaItems(s, { trainerOnly: !timeGridView })');
    expect(memberPage).toContain('<ActivityMetaIcon name={item.icon}');
  });

  it('marks a Professional Service event with the briefcase only when it is one', () => {
    const block = memberPage.split('{s.professional_service && (')[1]!.slice(0, 500);
    expect(block).toContain('<ActivityMetaIcon name="service"');
  });
});

// #4608 — the Day view's details popover names Center, Space and Trainer with
// the icons they wear everywhere else, and draws no icon set of its own.
describe('Admin calendar Day view details popover', () => {
  const modal = read('apps/admin/src/app/[locale]/calendar/EventDayDetailsModal.tsx');

  it.each(['center', 'space', 'trainer'])('draws the %s through ActivityMetaIcon', (name) => {
    expect(modal).toContain(`icon="${name}"`);
    expect(modal).toContain("import { ActivityMetaIcon");
    expect(modal).not.toContain('<svg');
  });

  it('opens from the Day view thumbnail only', () => {
    expect(adminPage).toContain("viewType === 'timeGridDay' ? eventDayDetails(");
    expect(adminPage).toContain("closest?.('[data-event-thumbnail]')");
  });
});
