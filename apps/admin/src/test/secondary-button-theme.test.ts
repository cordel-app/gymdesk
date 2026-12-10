import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { secondaryBtnSmall, secondaryBtnStyle } from '@/components/formChrome';
import { secondaryActionColors } from '@/components/ui';

// #4235 — every neutral/secondary button follows Global Style → Buttons →
// Secondary Button, through formChrome's two shared helpers.

const SRC = join(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test' ? [] : sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('secondary buttons follow the Global Style Secondary Button', () => {
  it('builds both helpers from the Secondary Button tokens', () => {
    for (const style of [secondaryBtnStyle, secondaryBtnSmall]) {
      expect(style.background).toBe(secondaryActionColors.background);
      expect(style.color).toBe(secondaryActionColors.color);
      expect(style.border).toBe(secondaryActionColors.border);
      expect(String(style.color)).toContain('--gd-secondary-btn-text');
      expect(String(style.background)).toContain('--gd-secondary-btn');
    }
  });

  it('keeps the two sizes', () => {
    expect(secondaryBtnStyle.padding).toBe('9px 18px');
    expect(secondaryBtnStyle.fontSize).toBe(15);
    expect(secondaryBtnSmall.padding).toBe('6px 12px');
    expect(secondaryBtnSmall.fontSize).toBe(13);
  });

  it('leaves no hard-coded #444 neutral button in the admin app', () => {
    const offenders = sources(SRC).filter((file) => {
      const src = readFileSync(file, 'utf8');
      return /btn(Style|Small)\([^)]*['"]#444(444)?['"][^)]*\)/.test(src)
        || /const cancelBtnStyle\b/.test(src);
    });
    expect(offenders).toEqual([]);
  });
});
