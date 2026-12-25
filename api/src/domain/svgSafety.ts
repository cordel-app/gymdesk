/**
 * What an uploaded SVG may contain. An `<img>` never runs an SVG's code, but the same file opened as a
 * page does, on the origin that serves it, so a logo with active content is refused rather than cleaned:
 * a cleaner that misses one spelling stores it. Pure; `THEME_LOGO_CSP` is the second layer.
 */
export type SvgProblem = 'not_svg' | 'active_content';

export const SVG_PROBLEM_MESSAGES: Record<SvgProblem, string> = {
  not_svg: 'The file is not a valid SVG image (UTF-8).',
  active_content: 'The SVG contains scripts, links or embedded content that are not allowed. Export it as a plain SVG, or use a PNG.',
};

/** Sent with a theme logo's bytes: opened as a page, it runs nothing and has no origin. */
export const THEME_LOGO_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox";

const ACTIVE = [
  // A DOCTYPE's own declarations can add text and attributes that appear nowhere in the drawing.
  /<!(?:ENTITY|ATTLIST|ELEMENT|NOTATION)/i,
  /<\?xml-stylesheet/i,
  // Elements that run or embed something, under any namespace prefix.
  /<(?:[^\s<>/:]+:)?(?:script|foreignObject|handler|listener|iframe|object|embed)(?![\w.-])/i,
  // Any element of the HTML namespace.
  /1999\/xhtml/i,
];
/**
 * An `on…` attribute, whatever precedes it (space, slash or a closing quote). XML always quotes a value.
 * Matched on the whole text, not tag by tag: a quote left open in a comment would hide the next tag.
 */
const EVENT_ATTRIBUTE = /[\s"'/]on[a-z]+\s*=\s*["']/i;
/** Read with every space and control character removed, as a browser reads a scheme. */
const ACTIVE_SCHEME = /javascript:|vbscript:|data:(?:text\/(?!css|plain)|application\/(?:xhtml|xml|javascript|ecmascript)|image\/svg)/i;

const decodeCharacterReferences = (text: string): string => text
  .replace(/&#(?:x([0-9a-f]+)|([0-9]+));/gi, (whole, hex, dec) => {
    const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

export function svgUploadProblem(bytes: Buffer): SvgProblem | null {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return 'not_svg';
  }
  const encoding = /^\s*<\?xml[^>]*\sencoding\s*=\s*["']([^"']*)["']/i.exec(text)?.[1];
  if (text.includes('\0') || (encoding !== undefined && !/^(utf-8|us-ascii)$/i.test(encoding))) return 'not_svg';
  if (!/<(?:[^\s<>/:]+:)?svg[\s/>]/.test(text)) return 'not_svg';

  const decoded = decodeCharacterReferences(text);
  if (ACTIVE.some((pattern) => pattern.test(decoded))) return 'active_content';
  if (EVENT_ATTRIBUTE.test(text)) return 'active_content';
  if (ACTIVE_SCHEME.test(decoded.replace(/[\s\u0000-\u001f\u007f]/g, ''))) return 'active_content';
  return null;
}
