import { strToU8, zipSync } from 'fflate';

/**
 * #3171 — a minimal Office Open XML (.xlsx) writer: one worksheet of header + rows,
 * numbers as numeric cells and everything else as inline strings.
 *
 * It is built over `fflate` (already the app's ZIP library, #2952) rather than a
 * spreadsheet dependency, because one sheet of plain values is all a list export needs.
 * Pure: it returns the file's bytes; the page decides how to hand them to the browser.
 */

export type XlsxCell = string | number | null | undefined;

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Escapes XML text, and drops the control characters XML 1.0 cannot carry. */
export function xmlEscape(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** `0` → `A`, `25` → `Z`, `26` → `AA`. */
export function columnLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * #3808: how a column's numbers are shown. `eur` is a two-decimal euro amount, `int` a
 * whole count; text cells and blank cells are unaffected. Indexes into `cellXfs` below.
 * #4668: `date` / `datetime` show a date serial (days since 1899-12-30, see
 * `gymSpreadsheetDateOnly()` / `gymSpreadsheetDateTime()`) in the workbook's date formats.
 */
export type XlsxColumnFormat = 'eur' | 'int' | 'date' | 'datetime' | null;
const FORMAT_STYLE: Record<Exclude<XlsxColumnFormat, null>, number> = { eur: 2, int: 3, date: 4, datetime: 5 };

/** #4668: the display formats of `date` / `datetime` cells, one pair per workbook. */
export interface XlsxWorkbookOptions {
  dateFormat?: string;
  dateTimeFormat?: string;
}

function cellXml(value: XlsxCell, ref: string, bold: boolean, format: XlsxColumnFormat = null): string {
  const styleId = bold ? 1 : (format && typeof value === 'number' ? FORMAT_STYLE[format] : 0);
  const style = styleId ? ` s="${styleId}"` : '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${ref}"${style}><v>${value}</v></c>`;
  }
  const text = value === null || value === undefined ? '' : String(value);
  if (text === '') return `<c r="${ref}"${style}/>`;
  return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
}

export function worksheetXml(header: string[], rows: XlsxCell[][], formats: XlsxColumnFormat[] = []): string {
  const all: XlsxCell[][] = [header, ...rows];
  const body = all.map((row, r) => {
    const cells = row.map((v, c) => cellXml(v, `${columnLetter(c)}${r + 1}`, r === 0, formats[c] ?? null)).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  const cols = header.length
    ? `<cols>${header.map((h, i) => {
      const longest = Math.max(h.length, ...rows.map((row) => String(row[i] ?? '').length));
      // #4668: a date cell's text is its display format, not its serial number.
      const minWidth = formats[i] === 'datetime' ? 20 : formats[i] === 'date' ? 12 : 8;
      const width = Math.min(60, Math.max(minWidth, longest + 2));
      return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`;
    }).join('')}</cols>`
    : '';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + cols
    + `<sheetData>${body}</sheetData>`
    + '</worksheet>';
}

export interface XlsxSheet {
  name: string;
  header: string[];
  rows: XlsxCell[][];
  /** #3808: per column, how its numbers are shown (absent = plain). */
  formats?: XlsxColumnFormat[];
}

function sheetName(name: string, index: number): string {
  return xmlEscape(name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || `Sheet${index + 1}`);
}

/** The bytes of a one-sheet workbook. A sheet name is cut to Excel's 31 characters. */
export function buildXlsx(sheetTitle: string, header: string[], rows: XlsxCell[][]): Uint8Array {
  return buildXlsxWorkbook([{ name: sheetTitle, header, rows }]);
}

/** #3808: the bytes of a workbook of one or more sheets, in the order given. */
export function buildXlsxWorkbook(sheets: XlsxSheet[], options: XlsxWorkbookOptions = {}): Uint8Array {
  const list = sheets.length ? sheets : [{ name: 'Sheet1', header: [], rows: [] }];
  const dateFormat = xmlEscape(options.dateFormat ?? 'dd/mm/yyyy');
  const dateTimeFormat = xmlEscape(options.dateTimeFormat ?? 'dd/mm/yyyy hh:mm');
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + '</Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<sheets>${list.map((sh, i) => `<sheet name="${sheetName(sh.name, i)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`
      + '</workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
      + '</Relationships>',
    ),
    'xl/styles.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<numFmts count="3"><numFmt numFmtId="164" formatCode="#,##0.00\\ &quot;€&quot;"/>'
      + `<numFmt numFmtId="165" formatCode="${dateFormat}"/><numFmt numFmtId="166" formatCode="${dateTimeFormat}"/></numFmts>`
      + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
      + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
      + '<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
      + '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
      + '<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>'
      + '</styleSheet>',
    ),
  };
  list.forEach((sh, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(worksheetXml(sh.header, sh.rows, sh.formats));
  });
  return zipSync(files, { level: 6 });
}
