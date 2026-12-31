/**
 * #4871 — the up/down buttons of a native number input, in the Theme's colours.
 * Browsers draw them as a light box whatever the input wears, which stood out on
 * a dark Input Background. They stay the browser's own buttons, so clicking,
 * holding and the arrow keys work as before; only the drawing changes:
 *
 * - Chromium and Safari let a stylesheet draw them. The two arrows are a mask
 *   over `background-color: currentColor` (as #4555 does for the date icons), so
 *   they are the input's text colour and the input's own background shows behind.
 * - Firefox does not, but picks a light or a dark drawing from `color-scheme`.
 *   `--gd-input-color-scheme` says which, written from the Input Background by
 *   `inputColorScheme()` wherever `--gd-input-bg` is written.
 *
 * This file is the same in `apps/admin` and `apps/member` (the two apps share no
 * frontend module); `number-input-spinner.test.ts` fails if they differ.
 */
const SPINNER_ARROWS_ICON = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 9l4-4 4 4M4 15l4 4 4-4'/%3E%3C/svg%3E\")";

export const NUMBER_INPUT_SPINNER_CSS = `
input[type="number"] {
  color-scheme: var(--gd-input-color-scheme, light);
}
input[type="number"]::-webkit-inner-spin-button {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 1.5em;
  margin: 0 0 0 4px;
  background-color: currentColor;
  -webkit-mask: ${SPINNER_ARROWS_ICON} center / contain no-repeat;
  mask: ${SPINNER_ARROWS_ICON} center / contain no-repeat;
  cursor: pointer;
}
`;

/** Whether an `#rrggbb` Input Background is a dark or a light surface (perceived brightness, 0–255). */
export function inputColorScheme(background: string): 'dark' | 'light' {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 < 128 ? 'dark' : 'light';
}
