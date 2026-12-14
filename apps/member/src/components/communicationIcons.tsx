/**
 * #3563: the icons a staff communication may carry — 34 original, solid-fill
 * vector drawings on one 24 × 24 grid (#4382 added the last ten, appended so no
 * stored id moves, and redrew the flexed biceps), plus the "no icon" symbol (a zero with a
 * diagonal strike-through).
 *
 * This file is copied **verbatim** into both apps (`apps/admin/src/components/`
 * and `apps/member/src/components/`), because the two apps share no frontend
 * module; `api/src/test/communication-icons.unit.test.ts` fails the build if the
 * copies differ or if the ids drift from `COMMUNICATION_ICONS` in
 * `api/src/domain/staffCommunication.ts`, which is the accepted set the API validates.
 *
 * Every drawing fills with `currentColor`, so the caller decides the colour: the
 * Admin's picker the Theme's primary colour, the Members App the message's text
 * colour. Nothing here names a colour, a label or a locale key.
 */
import type React from 'react';

export const COMMUNICATION_ICON_IDS = [
  'info', 'warning', 'flexed_biceps', 'dumbbell', 'hourglass', 'trumpet',
  'trophy', 'target', 'water_bottle', 'heart_rate', 'calendar', 'bell',
  'medal', 'stopwatch', 'stretching', 'running_shoe', 'checklist', 'star',
  'moon', 'apple', 'kettlebell', 'boxing_glove', 'bicycle', 'yoga',
  'megaphone', 'fire', 'lightning', 'gift', 'party_popper', 'thumbs_up',
  'swimming', 'weight_scale', 'sun', 'location_pin',
] as const;

export type CommunicationIconId = (typeof COMMUNICATION_ICON_IDS)[number];

export function isCommunicationIconId(value: unknown): value is CommunicationIconId {
  return typeof value === 'string' && (COMMUNICATION_ICON_IDS as readonly string[]).includes(value);
}

/** One drawing: one or more paths, each with its own fill rule. */
type Drawing = ReadonlyArray<{ d: string; evenOdd?: boolean }>;

const NO_ICON: Drawing = [
  { d: 'M12 3c3.9 0 6.5 4 6.5 9s-2.6 9-6.5 9-6.5-4-6.5-9 2.6-9 6.5-9z M12 6c-2 0-3.5 2.7-3.5 6s1.5 6 3.5 6 3.5-2.7 3.5-6-1.5-6-3.5-6z', evenOdd: true },
  { d: 'M18.6 2.2l1.6 1.2L5.4 21.8l-1.6-1.2z' },
];

const DRAWINGS: Record<CommunicationIconId, Drawing> = {
  info: [{ d: 'M12 2a10 10 0 1 1 0 20a10 10 0 1 1 0-20z M10.8 10h2.4v7.5h-2.4z M12 5.8a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3z', evenOdd: true }],
  warning: [{ d: 'M12 1.8L23.2 21.5H.8z M10.8 8.5h2.4v6.5h-2.4z M12 16.3a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3z', evenOdd: true }],
  flexed_biceps: [{ d: 'M2 22v-4.5c.8-2.7 2.6-5.3 5.6-6.1 3-.8 5.8.2 7 2.2l.7-4.4c-1.4-.2-2.5-1.3-2.4-2.6l.3-2.6c.2-1.2 1.2-2 2.4-2h2.8c1.3 0 2.2 1.1 2.1 2.4l-.4 4.6 1.3 9.2c.3 2.2-1.4 3.8-3.6 3.8z M13.3 5.2h3.4v1.2h-3.4z M6.6 16c1.2-1.4 3-2 4.8-1.6l-.3 1.2c-1.4-.3-2.8.2-3.6 1.2z', evenOdd: true }],
  dumbbell: [{ d: 'M1 9.5h2v5H1z M3.5 6.5h3.2v11H3.5z M6.7 10.8h10.6v2.4H6.7z M17.3 6.5h3.2v11h-3.2z M21 9.5h2v5h-2z' }],
  hourglass: [{ d: 'M5.5 2h13v2.2c0 3.2-2 5.5-4.6 7.8 2.6 2.3 4.6 4.6 4.6 7.8V22h-13v-2.2c0-3.2 2-5.5 4.6-7.8C7.5 9.7 5.5 7.4 5.5 4.2z M8.6 19.5h6.8c-.4-1.8-1.7-3.2-3.4-4.6-1.7 1.4-3 2.8-3.4 4.6z', evenOdd: true }],
  trumpet: [
    { d: 'M1.5 10h3v4h-3z M4.5 10.8h9.5l8-5.3v13l-8-5.3H4.5z' },
    { d: 'M7.2 6.5h1.8v4.3H7.2z M10.4 6.5h1.8v4.3h-1.8z M6.6 5.5h3v1.4h-3z M9.8 5.5h3v1.4h-3z' },
  ],
  trophy: [{ d: 'M6.5 2.5h11V4h3.5v2.5c0 3.2-2.2 5.6-5.1 6.1A5.5 5.5 0 0 1 13.2 15v3h3.3v3.5h-9V18h3.3v-3a5.5 5.5 0 0 1-2.7-2.4C5.2 12.1 3 9.7 3 6.5V4h3.5z M5 6v.5c0 1.8 1 3.2 2.3 3.8A9 9 0 0 1 6.5 6z M19 6h-1.5a9 9 0 0 1-.8 4.3C18 9.7 19 8.3 19 6.5z', evenOdd: true }],
  target: [{ d: 'M12 2a10 10 0 1 1 0 20a10 10 0 1 1 0-20z M12 5a7 7 0 1 0 0 14a7 7 0 1 0 0-14z M12 8a4 4 0 1 1 0 8a4 4 0 1 1 0-8z M12 10.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3z', evenOdd: true }],
  water_bottle: [{ d: 'M9.5 1h5v2.2h-5z M9 3.7h6v1.8l2.2 3.2V20a2 2 0 0 1-2 2H8.8a2 2 0 0 1-2-2V8.7L9 5.5z M8.8 12v4.5h6.4V12c-1.1.6-2.1.6-3.2 0s-2.1-.6-3.2 0z', evenOdd: true }],
  heart_rate: [{ d: 'M12 21.2l-1.5-1.3C5 15 2 12.2 2 8.5A5 5 0 0 1 7 3.5c2 0 3.6 1 5 2.6 1.4-1.6 3-2.6 5-2.6a5 5 0 0 1 5 5c0 3.7-3 6.5-8.5 11.4z M4.8 11.2h3.5l1.7-2.8 3 5.6 1.7-2.8h4.5v1.6h-3.6l-2.6 4.3-3-5.6-.8 1.3H4.8z', evenOdd: true }],
  calendar: [{ d: 'M2.5 5h19v17h-19z M4.5 9.5v10.5h15V9.5z M6.5 1.5h2.4V5H6.5z M15.1 1.5h2.4V5h-2.4z M6.5 11.5h3v3h-3z M10.5 11.5h3v3h-3z M14.5 11.5h3v3h-3z M6.5 15.5h3v3h-3z M10.5 15.5h3v3h-3z', evenOdd: true }],
  bell: [{ d: 'M12 1.5a2 2 0 0 1 2 2v.6a6.5 6.5 0 0 1 4.5 6.2v4.9l2.3 3.3H3.2l2.3-3.3v-4.9a6.5 6.5 0 0 1 4.5-6.2v-.6a2 2 0 0 1 2-2z M9.2 19.5h5.6a2.8 2.8 0 0 1-5.6 0z' }],
  medal: [
    { d: 'M5.5 1.5h4.6l3.2 7.3H8.7z M13.9 1.5h4.6l-3.2 7.3h-2z' },
    { d: 'M12 9a6.6 6.6 0 1 1 0 13.2A6.6 6.6 0 1 1 12 9z M12 11.8l1.2 2.4 2.6.4-1.9 1.8.5 2.6L12 17.8l-2.4 1.2.5-2.6-1.9-1.8 2.6-.4z', evenOdd: true },
  ],
  stopwatch: [
    { d: 'M9.5 1h5v2.2h-5z M10.9 3.2h2.2v1.4h-2.2z M18.1 4.4l1.5-1.5 1.8 1.8-1.5 1.5z' },
    { d: 'M12 4.5a8.8 8.8 0 1 1 0 17.6a8.8 8.8 0 1 1 0-17.6z M10.9 8h2.2v6.4h-2.2z', evenOdd: true },
  ],
  stretching: [{ d: 'M12 2.5a2.1 2.1 0 1 1 0 4.2a2.1 2.1 0 1 1 0-4.2z M3.8 3.2l1.5-1.1 5.6 5.7h2.2l5.6-5.7 1.5 1.1-5.4 6.4v3.6l3.7 7.9-1.9.9-4.1-6.6h-1l-4.1 6.6-1.9-.9 3.7-7.9V9.6z' }],
  running_shoe: [
    { d: 'M1.5 18v-4.2l3.2-.9 2.4-5.4 3.2 1.1-1 2.9 3.5 1.2 1.3-1.3 1.4 1 -1 1 4 .9c3.1.7 4.5 2.3 4.5 3.7v1z' },
    { d: 'M1.5 19.3h21v2.2h-21z' },
  ],
  checklist: [{ d: 'M4.5 2.5h15v19.5h-15z M7 6.5v3h3v-3z M11.5 7.2v1.6h5.5V7.2z M7 11.5v3h3v-3z M11.5 12.2v1.6h5.5v-1.6z M7 16.5v3h3v-3z M11.5 17.2v1.6h5.5v-1.6z', evenOdd: true }],
  star: [{ d: 'M12 1.8l3.1 6.6 7.2.9-5.3 5 1.4 7.2L12 18l-6.4 3.5 1.4-7.2-5.3-5 7.2-.9z' }],
  moon: [{ d: 'M20.5 15.2A9.2 9.2 0 0 1 8.8 3.5a9.2 9.2 0 1 0 11.7 11.7z' }],
  apple: [{ d: 'M12 7.3c-1.2-1-3.1-1.5-4.6-1-2.7.9-3.9 3.9-3.4 7.1.6 4.1 3.3 8.1 5.7 8.1 1 0 1.4-.5 2.3-.5s1.3.5 2.3.5c2.4 0 5.1-4 5.7-8.1.5-3.2-.7-6.2-3.4-7.1-1.5-.5-3.4 0-4.6 1z M11.3 6.2c-.1-2.4 1.1-4 3.4-4.6l.6 1.3c-1.6.6-2.4 1.7-2.4 3.4z' }],
  kettlebell: [{ d: 'M8.3 2.5h7.4a3.3 3.3 0 0 1 3.3 3.3v2.4l-1.1 1.9a7.3 7.3 0 1 1-11.8 0L5 8.2V5.8a3.3 3.3 0 0 1 3.3-3.3z M7.8 5.2v3.3c1.2-.6 2.6-1 4.2-1s3 .4 4.2 1V5.2z', evenOdd: true }],
  boxing_glove: [
    { d: 'M5.5 7.5A5.5 5.5 0 0 1 11 2h2.5a5.5 5.5 0 0 1 5.5 5.5v5.8a4.3 4.3 0 0 1-3 4.1V18H8.2v-1.4a5 5 0 0 1-3.5-4.8V9.6a2 2 0 0 1 .8-1.6z' },
    { d: 'M7.5 19.2h9.5v3H7.5z' },
  ],
  bicycle: [
    { d: 'M5.5 11.5a5 5 0 1 1 0 10a5 5 0 1 1 0-10z M5.5 13.5a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M18.5 11.5a5 5 0 1 1 0 10a5 5 0 1 1 0-10z M18.5 13.5a3 3 0 1 0 0 6a3 3 0 1 0 0-6z', evenOdd: true },
    { d: 'M4.6 16l4.1-8.4h6.4l4.3 7.9-1.6.9-3.9-7.1H10l-3.8 7.6z M10.5 16.3l3-7.5 1.7.7-3 7.5z M7.5 5.2h4.2v1.7H7.5z M14.4 4.4h3v1.6h-3z' },
  ],
  yoga: [{ d: 'M12 1.8a2.3 2.3 0 1 1 0 4.6a2.3 2.3 0 1 1 0-4.6z M12 7.4c1.6 0 2.7 1.1 3 2.7l.6 3.3 3.8 2.1-.9 1.6-3.4-1.7-.2 1.8h4.6v2.3H4.5v-2.3h4.6l-.2-1.8-3.4 1.7-.9-1.6 3.8-2.1.6-3.3c.3-1.6 1.4-2.7 3-2.7z' }],
  megaphone: [{ d: 'M2 9h4.5l10-5.5v17L6.5 15H2z M6 15.6h3.2l1.3 5.9H7.3z M18.5 10.8H22v2.4h-3.5z M18.4 6.6l3-1.8 1.2 2.1-3 1.8z M18.4 17.4l1.2-2.1 3 1.8-1.2 2.1z' }],
  fire: [{ d: 'M12 1.5c1 3.5 6.5 6.2 6.5 12.2a6.5 6.5 0 0 1-13 0c0-2.6 1.3-4.6 2.8-6 .1 1.9.9 3.3 2.2 4-.3-3.6.3-7 1.5-10.2z M12 13c-.3 1.6-2.5 2.8-2.5 5a2.5 2.5 0 0 0 5 0c0-2.2-2.2-3.4-2.5-5z', evenOdd: true }],
  lightning: [{ d: 'M14 1.5L4 13.5h6.5L9 22.5l11-13h-6.5z' }],
  gift: [{ d: 'M2.5 7.5h8.3v4H2.5z M13.2 7.5h8.3v4h-8.3z M4 12.8h6.8v8.7H4z M13.2 12.8H20v8.7h-6.8z M12 7.2c-1.5-3-5.5-4.2-6.3-2.2-.7 1.7 2.3 2.4 6.3 2.2z M12 7.2c1.5-3 5.5-4.2 6.3-2.2.7 1.7-2.3 2.4-6.3 2.2z' }],
  party_popper: [{ d: 'M2 22l5-13.5 8.5 8.5z M14 1.5h2v3.2h-2z M19.3 5.6l1.4 1.4-2.3 2.3-1.4-1.4z M18.8 12.5h3.4v2h-3.4z M10 4a1.3 1.3 0 1 1 0 2.6a1.3 1.3 0 1 1 0-2.6z M21 1.8a1.2 1.2 0 1 1 0 2.4a1.2 1.2 0 1 1 0-2.4z M10.6 11.2c.9-2.6 2.8-3.9 5.5-3.7l-.2 1.9c-1.7-.1-2.9.7-3.5 2.4z' }],
  thumbs_up: [{ d: 'M2 10h4v11.5H2z M7.5 10.5l3.8-7.2c.4-.8 1.4-1.1 2.2-.7 1.1.5 1.6 1.8 1.3 3L13.9 9h5.6c1.5 0 2.6 1.4 2.3 2.9l-1.6 7.6c-.3 1.3-1.4 2-2.7 2H7.5z' }],
  swimming: [{ d: 'M17.6 7a2.3 2.3 0 1 1 0 4.6a2.3 2.3 0 1 1 0-4.6z M2.5 13.4l11.2-3.4.7 2.3-11.2 3.4z M13.4 10.9L8.8 5.9l1.8-1.6 4.6 5.1z M1.5 15.8c1.7 0 1.8-1.3 3.5-1.3s1.8 1.3 3.5 1.3 1.8-1.3 3.5-1.3 1.8 1.3 3.5 1.3 1.8-1.3 3.5-1.3 1.8 1.3 3.5 1.3v2.2c-1.7 0-1.8-1.3-3.5-1.3s-1.8 1.3-3.5 1.3-1.8-1.3-3.5-1.3-1.8 1.3-3.5 1.3-1.8-1.3-3.5-1.3S3.2 18 1.5 18z M1.5 20.3c1.7 0 1.8-1.3 3.5-1.3s1.8 1.3 3.5 1.3 1.8-1.3 3.5-1.3 1.8 1.3 3.5 1.3 1.8-1.3 3.5-1.3 1.8 1.3 3.5 1.3v2.2c-1.7 0-1.8-1.3-3.5-1.3s-1.8 1.3-3.5 1.3-1.8-1.3-3.5-1.3-1.8 1.3-3.5 1.3-1.8-1.3-3.5-1.3-1.8 1.3-3.5 1.3z' }],
  weight_scale: [
    { d: 'M5 2.5h14a2.5 2.5 0 0 1 2.5 2.5v14a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 19V5A2.5 2.5 0 0 1 5 2.5z M7 6.8a7.5 7.5 0 0 1 10 0l-2 3.6a4.5 4.5 0 0 0-6 0z', evenOdd: true },
    { d: 'M11.3 6.6h1.4l-.2 3.4h-1z' },
  ],
  sun: [{ d: 'M12 6.8a5.2 5.2 0 1 1 0 10.4a5.2 5.2 0 1 1 0-10.4z M10.9 1h2.2v3.5h-2.2z M10.9 19.5h2.2V23h-2.2z M1 10.9h3.5v2.2H1z M19.5 10.9H23v2.2h-3.5z M3.3 4.8l1.5-1.5 2.5 2.5-1.5 1.5z M19.2 3.3l1.5 1.5-2.5 2.5-1.5-1.5z M4.8 20.7l-1.5-1.5 2.5-2.5 1.5 1.5z M20.7 19.2l-1.5 1.5-2.5-2.5 1.5-1.5z' }],
  location_pin: [{ d: 'M12 1.5a7.5 7.5 0 0 1 7.5 7.5c0 5.3-7.5 13.5-7.5 13.5S4.5 14.3 4.5 9A7.5 7.5 0 0 1 12 1.5z M12 6a3 3 0 1 0 0 6a3 3 0 1 0 0-6z', evenOdd: true }],
};

function Svg({ drawing, size, title }: { drawing: Drawing; size: number; title?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      focusable="false"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      aria-label={title}
      style={{ display: 'block', flexShrink: 0 }}
    >
      {drawing.map((p, i) => (
        <path key={i} d={p.d} fillRule={p.evenOdd ? 'evenodd' : undefined} clipRule={p.evenOdd ? 'evenodd' : undefined} />
      ))}
    </svg>
  );
}

/** One communication icon, in `currentColor`. Decorative unless `title` is given. */
export function CommunicationIcon({ id, size = 20, title }: { id: CommunicationIconId; size?: number; title?: string }): React.ReactElement {
  return <Svg drawing={DRAWINGS[id]} size={size} title={title} />;
}

/** The "no icon" symbol — a zero with a diagonal strike-through. */
export function NoCommunicationIcon({ size = 20, title }: { size?: number; title?: string }): React.ReactElement {
  return <Svg drawing={NO_ICON} size={size} title={title} />;
}
