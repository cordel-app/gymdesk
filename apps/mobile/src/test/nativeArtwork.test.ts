import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyArtwork, artworkDir } from '../nativeArtwork';

// #4631: the artwork of a profile reaches both native projects. Run on a copy of the
// workspace, because the committed projects must keep the generic app's artwork.
const WORKSPACE = join(__dirname, '..', '..');
const RES = 'android/app/src/main/res';
const ASSETS = 'ios/App/App/Assets.xcassets';
let copy: string;

beforeAll(() => {
  copy = mkdtempSync(join(tmpdir(), 'artwork-'));
  for (const dir of ['profiles', RES, ASSETS]) cpSync(join(WORKSPACE, dir), join(copy, dir), { recursive: true });
});
afterAll(() => rmSync(copy, { recursive: true, force: true }));

describe('applyArtwork()', () => {
  it('writes nothing for the app the committed projects already carry', async () => {
    expect(await applyArtwork(copy, artworkDir(copy, 'cordel-fitness', 'cordel-fitness'))).toEqual([]);
  });

  it('replaces every icon and launch screen, keeping each file’s size, and is idempotent', async () => {
    const source = artworkDir(copy, 'eforge', 'cordel-fitness');
    const written = await applyArtwork(copy, source);
    expect(written).toContain(`${RES}/mipmap-xxxhdpi/ic_launcher_foreground.png`);
    for (const path of written.filter((p) => p.endsWith('.png'))) {
      const [before, after] = await Promise.all([WORKSPACE, copy].map((root) => sharp(join(root, path)).metadata()));
      expect([after.width, after.height], path).toEqual([before.width, before.height]);
      expect(readFileSync(join(copy, path)).equals(readFileSync(join(WORKSPACE, path))), path).toBe(false);
    }
    expect(readFileSync(join(copy, RES, 'values/ic_launcher_background.xml'), 'utf8')).toContain('>#000000<');
    expect(await applyArtwork(copy, source)).toEqual([]);
  });

  it('uses the default profile’s artwork for a profile with none, and refuses when neither has it', () => {
    expect(artworkDir(copy, 'cordel-fitness-dev', 'cordel-fitness')).toBe(join(copy, 'profiles', 'cordel-fitness'));
    expect(() => artworkDir(copy, 'nothing', 'nothing-either')).toThrow(/has no artwork/);
  });
});
