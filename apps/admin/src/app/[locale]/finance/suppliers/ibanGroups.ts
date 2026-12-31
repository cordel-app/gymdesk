/**
 * #4883 — an IBAN typed in boxes of four characters: the country and check digits, then the
 * account. A Spanish IBAN is `ES91` and its 20 digits in five boxes. Whether the IBAN is valid is
 * the API's to say; this only decides which box each character goes in.
 */
const SIZE = 4;
/** `ES91` and five boxes: what an IBAN shows until it needs more. */
const SPANISH_BOXES = 6;
/** The longest IBAN the standard allows, 34 characters. */
const MAX_LENGTH = 34;
const MAX_BOXES = Math.ceil(MAX_LENGTH / SIZE);

export const emptyIbanGroups = (): string[] => Array<string>(SPANISH_BOXES).fill('');

export const joinIbanGroups = (groups: string[]): string => groups.join('');

const clean = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Until another country is typed, an IBAN is taken as Spanish, whose account has only digits. */
const isSpanish = (prefix: string): boolean => !/^[A-Z]{2}/.test(prefix) || prefix.startsWith('ES');

export const isDigitsOnlyGroup = (groups: string[], index: number): boolean => index > 0 && isSpanish(groups[0]);

/** Six boxes, and for another country one more each time the last one fills up. */
function fitBoxes(groups: string[]): string[] {
  let used = groups.length;
  while (used > 0 && !groups[used - 1]) used -= 1;
  const next = !isSpanish(groups[0]) && groups[used - 1]?.length === SIZE ? used + 1 : used;
  const count = Math.min(MAX_BOXES, Math.max(SPANISH_BOXES, next));
  return Array.from({ length: count }, (_, i) => groups[i] ?? '');
}

/** What one box holds after it is typed in. The other boxes keep theirs. */
export function typeIbanGroup(groups: string[], index: number, text: string): string[] {
  const value = clean(text).replace(isDigitsOnlyGroup(groups, index) ? /\D/g : '', '').slice(0, SIZE);
  return fitBoxes(groups.map((g, i) => (i === index ? value : g)));
}

/**
 * The boxes after a paste in box `index`, whose text around the selection is `before` and `after`,
 * and the box to continue in. A whole IBAN fills every box and the 20 digits of a Spanish one fill
 * the five after the first, whichever box they are pasted in; anything else runs on from that box.
 * `null` when it does not fit, so that no character is dropped unseen.
 */
export function pasteIban(
  groups: string[], index: number, text: string, before = '', after = '',
): { groups: string[]; focus: number } | null {
  const pasted = clean(text).replace(/^IBAN(?=[A-Z]{2}\d{2})/, '');
  if (!pasted) return null;
  let next: string[];
  let start = index;
  let value = before + pasted + after;
  if (/^[A-Z]{2}\d{2}.{5,}/.test(pasted)) {
    next = [];
    start = 0;
    value = pasted;
  } else if (/^\d{20}$/.test(pasted) && isSpanish(groups[0])) {
    next = [groups[0]];
    start = 1;
    value = pasted;
  } else {
    next = [...groups];
  }
  const chunks = value.match(/.{1,4}/g) ?? [];
  chunks.forEach((chunk, i) => { next[start + i] = chunk; });
  const spanish = isSpanish(next[0]);
  if (spanish && (next.length > SPANISH_BOXES || /\D/.test(next.slice(1).join('')))) return null;
  if (next.length > MAX_BOXES || joinIbanGroups(next).length > MAX_LENGTH) return null;
  const fitted = fitBoxes(next);
  const last = start + chunks.length - 1;
  return { groups: fitted, focus: Math.min(chunks[chunks.length - 1].length === SIZE ? last + 1 : last, fitted.length - 1) };
}
