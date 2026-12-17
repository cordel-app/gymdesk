/**
 * #4555 — the calendar and clock icons of a native date/time input, painted in
 * the input's own text colour. Chromium (and the Android WebView) draws
 * `::-webkit-calendar-picker-indicator` as a fixed dark glyph, which all but
 * vanished on a dark Input Background; here the glyph is a mask over
 * `background-color: currentColor`, so it is exactly the colour of the value
 * beside it and is as readable as that value under every Theme. Only the
 * drawing changes: the indicator is still the browser's own, so tapping it
 * opens the native picker as before. The rules name the five date/time types
 * rather than every `input`, because a text input with a `list` wears the same
 * pseudo-element as its dropdown arrow.
 *
 * The Admin's copy lives in `apps/admin/src/components/formChrome.ts`; the two
 * apps share no frontend module. Mounted once by `ThemeProvider`.
 */
const DATE_PICKER_CALENDAR_ICON = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='4' width='18' height='18' rx='2'/%3E%3Cpath d='M16 2v4M8 2v4M3 10h18'/%3E%3C/svg%3E\")";
const DATE_PICKER_CLOCK_ICON = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M12 7v5l3 2'/%3E%3C/svg%3E\")";
export const DATE_INPUT_ICON_CSS = `
input[type="date"]::-webkit-calendar-picker-indicator,
input[type="datetime-local"]::-webkit-calendar-picker-indicator,
input[type="month"]::-webkit-calendar-picker-indicator,
input[type="week"]::-webkit-calendar-picker-indicator,
input[type="time"]::-webkit-calendar-picker-indicator {
  background-image: none;
  background-color: currentColor;
  -webkit-mask: var(--gd-picker-icon) center / contain no-repeat;
  mask: var(--gd-picker-icon) center / contain no-repeat;
  opacity: 1;
  cursor: pointer;
}
input[type="date"]::-webkit-calendar-picker-indicator,
input[type="datetime-local"]::-webkit-calendar-picker-indicator,
input[type="month"]::-webkit-calendar-picker-indicator,
input[type="week"]::-webkit-calendar-picker-indicator {
  --gd-picker-icon: ${DATE_PICKER_CALENDAR_ICON};
}
input[type="time"]::-webkit-calendar-picker-indicator {
  --gd-picker-icon: ${DATE_PICKER_CLOCK_ICON};
}
input:disabled::-webkit-calendar-picker-indicator {
  cursor: not-allowed;
}
`;
