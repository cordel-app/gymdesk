/** #4853 — the notes beneath a receipt's or invoice's line: small grey text, wrapped to the page. */
import type { PDFFont } from 'pdf-lib';

export const LINE_NOTE_SIZE = 8;
/** The height one row of a note takes. */
export const LINE_NOTE_HEIGHT = 10;
/** Nothing of the line table or the totals is drawn below this; what would be opens a new page. */
export const PAGE_FLOOR = 24;

// WinAnsi, as the documents' own `safe()`, plus the dashes and the euro sign the notes are written with.
const encodable = (s: string) => s.replace(/[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]/g, '?');

/** Every row the notes take, broken at spaces; a single word wider than `maxWidth` is cut into pieces. */
export function lineNoteRows(notes: readonly string[] | undefined, font: PDFFont, maxWidth: number): string[] {
  const fits = (s: string) => font.widthOfTextAtSize(s, LINE_NOTE_SIZE) <= maxWidth;
  const rows: string[] = [];
  for (const note of notes ?? []) {
    let row = '';
    for (let word of encodable(note).split(/\s+/)) {
      if (row && !fits(`${row} ${word}`)) { rows.push(row); row = ''; }
      while (!fits(word)) {
        let n = word.length - 1;
        while (n > 1 && !fits(word.slice(0, n))) n--;
        rows.push(word.slice(0, n));
        word = word.slice(n);
      }
      row = row ? `${row} ${word}` : word;
    }
    if (row) rows.push(row);
  }
  return rows;
}
