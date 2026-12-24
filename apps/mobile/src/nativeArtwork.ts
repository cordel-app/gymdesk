/**
 * #4631 — the one place an app profile's artwork (`profiles/<id>/icon.png` and
 * `splash.png`) becomes the launcher icons and launch screens of both native
 * projects. `scripts/apply-profile.ts` calls it, so a gym's app cannot be built
 * with its own name and another app's logo.
 *
 * - **The sizes are the project's own.** Every image replaced keeps the
 *   dimensions of the file it replaces, so there is no size table to keep in step.
 * - **The committed projects carry the stage-1 artwork.** When the iOS icon is
 *   already the profile's, nothing is written: a stage-1 apply reports no change.
 * - **A profile with no artwork takes the default profile's** (the dev app shares
 *   the generic app's logo). A gym's own profile must have both files, which
 *   `api/src/test/mobile-shell-profile.unit.test.ts` checks.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { NativeProjectFileError } from './nativeProjectFiles';

const IOS_ASSETS = 'ios/App/App/Assets.xcassets';
const IOS_ICON = `${IOS_ASSETS}/AppIcon.appiconset/AppIcon-512@2x.png`;
const IOS_SPLASHES = `${IOS_ASSETS}/Splash.imageset`;
const ANDROID_RES = 'android/app/src/main/res';
const ANDROID_BACKGROUND = `${ANDROID_RES}/values/ic_launcher_background.xml`;

/** The store icon's side, and the launch screen's, as the profile must supply them. */
export const ICON_SIZE = 1024;
export const SPLASH_SIZE = 2732;

/** An adaptive icon is drawn on 108dp, of which the launcher shows the middle 72dp. */
const ADAPTIVE_VISIBLE = 72 / 108;

/** The directory whose artwork a profile is built with. */
export function artworkDir(workspaceRoot: string, profileId: string, defaultProfileId: string): string {
  for (const id of [profileId, defaultProfileId]) {
    const dir = join(workspaceRoot, 'profiles', id);
    if (existsSync(join(dir, 'icon.png')) && existsSync(join(dir, 'splash.png'))) return dir;
  }
  throw new NativeProjectFileError(
    `App profile "${profileId}" has no artwork: put icon.png (${ICON_SIZE}×${ICON_SIZE}) and splash.png (${SPLASH_SIZE}×${SPLASH_SIZE}) in profiles/${profileId}/.`,
  );
}

async function readSquare(path: string, size: number): Promise<Buffer> {
  const file = readFileSync(path);
  const meta = await sharp(file).metadata();
  if (meta.width !== size || meta.height !== size) {
    throw new NativeProjectFileError(`${path} is ${meta.width}×${meta.height}; it must be ${size}×${size}.`);
  }
  return file;
}

/** The icon's top-left pixel, which fills whatever a launcher shows around the icon. */
async function backgroundColor(icon: Buffer): Promise<string> {
  const { data } = await sharp(icon)
    .extract({ left: 0, top: 0, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return `#${[...data.subarray(0, 3)].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function mask(size: number, radius: number): Buffer {
  return Buffer.from(
    `<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" fill="#fff"/></svg>`,
  );
}

async function launcherImage(icon: Buffer, name: string, size: number): Promise<Buffer> {
  if (name === 'ic_launcher_foreground.png') {
    const inner = Math.round(size * ADAPTIVE_VISIBLE);
    const before = Math.floor((size - inner) / 2);
    const after = size - inner - before;
    return sharp(icon)
      .resize(inner, inner)
      .ensureAlpha()
      .extend({ top: before, left: before, bottom: after, right: after, background: '#00000000' })
      .png()
      .toBuffer();
  }
  const radius = name === 'ic_launcher_round.png' ? size / 2 : size * 0.2;
  return sharp(icon)
    .resize(size, size)
    .ensureAlpha()
    .composite([{ input: mask(size, radius), blend: 'dest-in' }])
    .png()
    .toBuffer();
}

/**
 * Writes the artwork of `sourceDir` into both native projects and answers the
 * paths written, relative to the workspace. Empty when it is already there.
 */
export async function applyArtwork(workspaceRoot: string, sourceDir: string): Promise<string[]> {
  const icon = await readSquare(join(sourceDir, 'icon.png'), ICON_SIZE);
  const splash = await readSquare(join(sourceDir, 'splash.png'), SPLASH_SIZE);
  if (readFileSync(join(workspaceRoot, IOS_ICON)).equals(icon)) return [];

  if ((await sharp(icon).metadata()).hasAlpha) {
    throw new NativeProjectFileError(
      `${join(sourceDir, 'icon.png')} has transparency, which the App Store refuses. Export it without an alpha channel.`,
    );
  }

  const written = new Map<string, Buffer>();
  for (const name of readdirSync(join(workspaceRoot, IOS_SPLASHES))) {
    if (name.endsWith('.png')) written.set(`${IOS_SPLASHES}/${name}`, splash);
  }

  let launchers = 0;
  let splashes = 0;
  for (const dir of readdirSync(join(workspaceRoot, ANDROID_RES))) {
    if (!/^(mipmap|drawable)/.test(dir)) continue;
    for (const name of readdirSync(join(workspaceRoot, ANDROID_RES, dir))) {
      const path = `${ANDROID_RES}/${dir}/${name}`;
      const isLauncher = /^ic_launcher(_foreground|_round)?\.png$/.test(name);
      if (!isLauncher && name !== 'splash.png') continue;
      const { width, height } = await sharp(readFileSync(join(workspaceRoot, path))).metadata();
      if (!width || !height) throw new NativeProjectFileError(`Could not read the size of ${path}.`);
      if (isLauncher) {
        written.set(path, await launcherImage(icon, name, width));
        launchers += 1;
      } else {
        written.set(path, await sharp(splash).resize(width, height, { fit: 'cover' }).png().toBuffer());
        splashes += 1;
      }
    }
  }
  if (!launchers || !splashes) {
    throw new NativeProjectFileError(`No launcher icons or no launch screens found in ${ANDROID_RES}.`);
  }

  const colors = readFileSync(join(workspaceRoot, ANDROID_BACKGROUND), 'utf8');
  const pattern = /(<color name="ic_launcher_background">)[^<]*(<\/color>)/;
  if (!pattern.test(colors)) {
    throw new NativeProjectFileError(`Could not find ic_launcher_background in ${ANDROID_BACKGROUND}.`);
  }
  const background = await backgroundColor(icon);
  written.set(
    ANDROID_BACKGROUND,
    Buffer.from(colors.replace(pattern, (_m, open: string, close: string) => `${open}${background}${close}`)),
  );
  // Last, because it is what the next apply compares: a run that stopped half way
  // must not look finished.
  written.set(IOS_ICON, icon);

  for (const [path, bytes] of written) writeFileSync(join(workspaceRoot, path), bytes);
  return [...written.keys()];
}
