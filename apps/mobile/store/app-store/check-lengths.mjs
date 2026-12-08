// Checks listing.md against App Store Connect's character limits.
// Usage: node apps/mobile/store/app-store/check-lengths.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIMITS = { Name: 30, Subtitle: 30, 'Promotional text': 170, Keywords: 100, Description: 4000 };
const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'listing.md'), 'utf8');

let failed = false;
for (const section of text.split(/\n## /).filter((s) => /`(en-US|es-ES|ca)`/.test(s.split('\n')[0]))) {
  const locale = section.match(/`(en-US|es-ES|ca)`/)[1];
  for (const [field, limit] of Object.entries(LIMITS)) {
    // `**Field** (limit):` or `**Field**:`, then the value inline, on the next line or in a fence.
    const m = section.match(new RegExp(`\\*\\*${field}\\*\\*(?: \\(\\d+\\))?:[ \\t]*\\n?(?:\\n\`\`\`\\n([\\s\\S]*?)\\n\`\`\`|(.+))`));
    if (!m) { console.log(`${locale} ${field}: missing`); failed = true; continue; }
    const value = (m[1] ?? m[2]).trim();
    const length = [...value].length;
    const ok = length <= limit;
    if (!ok) failed = true;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${locale} ${field}: ${length}/${limit}`);
  }
}
process.exit(failed ? 1 : 0);
