import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

// #4231 — every dropdown (`<select>`) in the Admin and Members apps follows the
// Theme's Inputs section rather than a background, text or border colour of its
// own. The Base Exercises editor's Category and Equipment selects were drawn
// `#fff` on `1px solid #ccc` whatever the gym's theme, and so were some sixty
// more across the Admin app: an inline style beats `FORM_CONTROL_THEME_CSS`'s
// element selectors (#4028), so a select that spelled `background: '#fff'` kept
// a white box on a dark theme.
//
// The fix is one shared object, `inputControlColors` in the Admin's
// `components/formChrome.ts` (the `--gd-input-*` variables), which every select
// style spreads; this gate fails the build when a `<select>`'s inline style, or
// a style it names that is declared in the same file, spells a colour literal
// outside a `var(--…, fallback)`. It lives in the API suite for #1009's reason:
// CI runs `npm test` in `api/` only.

const APPS = join(__dirname, '..', '..', '..', 'apps');
const ROOTS = [join(APPS, 'admin', 'src'), join(APPS, 'member', 'src')];

/**
 * Dropdowns that are deliberately not input controls of a form, each with its
 * reason. They sit in the Admin's top header and are painted as part of it:
 * translucent white over the header's own themed band, inheriting its text
 * colour (#808), so the Inputs section's box would break the header.
 */
const ALLOWED = new Set([
  'admin/src/components/GymSelector.tsx',
  'admin/src/components/LanguagePicker.tsx',
]);

/** A colour literal that is not the fallback inside a `var(--name, …)`. */
const COLOR_LITERAL = /(?<!var\(--[a-z0-9-]+,\s*)(#[0-9a-fA-F]{3,8}\b|rgba?\(|'(white|black|gray|grey)')/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === 'node_modules' || name === 'test') continue;
      walk(path, out);
    } else if (name.endsWith('.tsx')) {
      out.push(path);
    }
  }
  return out;
}

/** The JSX opening tag starting at `start`, up to its `>` outside any `{…}`. */
function openingTag(src: string, start: number): string {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return src.slice(start, i);
  }
  return src.slice(start);
}

/** The expression inside `style={…}`, or null when the tag has none. */
function styleExpression(tag: string): string | null {
  const at = tag.indexOf('style={');
  if (at < 0) return null;
  let depth = 0;
  for (let i = at + 6; i < tag.length; i++) {
    if (tag[i] === '{') depth++;
    else if (tag[i] === '}') {
      depth--;
      if (depth === 0) return tag.slice(at + 7, i);
    }
  }
  return null;
}

/** The object literal a `const <id> = { … }` in the same file declares. */
function localDeclaration(src: string, id: string): string | null {
  const m = new RegExp(`(?:const|let)\\s+${id}\\b[^=\\n]*=\\s*\\{`).exec(src);
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

/** Every colour a select's style spells, following the local styles it names. */
function selectColorLiterals(src: string, expr: string, seen = new Set<string>()): string[] {
  const found: string[] = [];
  if (COLOR_LITERAL.test(expr)) found.push(expr.replace(/\s+/g, ' ').slice(0, 120));
  for (const [, id] of expr.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
    if (seen.has(id)) continue;
    seen.add(id);
    const decl = localDeclaration(src, id);
    if (decl) found.push(...selectColorLiterals(src, decl, seen).map((d) => `${id}: ${d}`));
  }
  return found;
}

describe('dropdowns follow the Theme\'s Inputs section (#4231)', () => {
  const files = ROOTS.flatMap((root) => walk(root));

  it('finds the selects it is meant to check', () => {
    const selects = files.reduce((n, f) => n + (readFileSync(f, 'utf-8').match(/<select\b/g) ?? []).length, 0);
    expect(selects).toBeGreaterThan(100);
  });

  it('no <select> spells a colour of its own', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(APPS, file).split('\\').join('/');
      if (ALLOWED.has(rel)) continue;
      const src = readFileSync(file, 'utf-8');
      for (const m of src.matchAll(/<select\b/g)) {
        const expr = styleExpression(openingTag(src, m.index!));
        if (!expr) continue;
        const line = src.slice(0, m.index).split('\n').length;
        for (const literal of selectColorLiterals(src, expr)) offenders.push(`${rel}:${line} ${literal}`);
      }
    }
    expect(offenders, 'spread `inputControlColors` (Admin formChrome) instead').toEqual([]);
  });

  it('the shared object is the Inputs section, fallbacks inside var() only', () => {
    const chrome = readFileSync(join(APPS, 'admin', 'src', 'components', 'formChrome.ts'), 'utf-8');
    const decl = localDeclaration(chrome, 'inputControlColors') ?? '';
    expect(decl).toContain("background: 'var(--gd-input-bg,");
    expect(decl).toContain("color: 'var(--gd-input-text,");
    expect(decl).toContain('var(--gd-input-border,');
    expect(decl).toContain("borderRadius: 'var(--gd-input-radius,");
    expect(COLOR_LITERAL.test(decl)).toBe(false);
    // The form control box is built from it, so the two cannot drift.
    expect(localDeclaration(chrome, 'formControlStyle')).toContain('...inputControlColors');
    // Focus and disabled are states an inline style cannot express: the
    // app-wide sheet paints them for every select.
    expect(chrome).toMatch(/:focus-visible[\s\S]*--gd-input-focus-border/);
    expect(chrome).toMatch(/:disabled[\s\S]*--gd-input-disabled-bg/);
  });

  it('the allowlist names files that still exist', () => {
    for (const rel of ALLOWED) expect(() => statSync(join(APPS, rel))).not.toThrow();
  });
});
