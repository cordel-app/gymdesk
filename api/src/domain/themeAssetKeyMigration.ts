// #3917 stage 2: which stored theme asset keys are not yet under the theme's slug-based folder,
// and where each belongs. Pure: the script (`api/theme-asset-key-migration.ts`) does the I/O.
//
// The target of every asset is the key its own builder gives today, so "already migrated" is
// simply "the stored key is the built one" — which is also what makes a second run find nothing,
// and what moves an older layout (`Branding/Logo/`, `Themes/…/Members/`) to the same place.

import { buildThemeFolderPrefix } from './themeFolders';
import { buildThemeHomeImageKey } from './themeHomeImage';
import { buildThemeLogoKey, THEME_LOGO_FOLDER } from './themeLogo';
import { buildThemeLogoSymbolKey } from './themeLogoSymbol';
import { buildThemeMemberImageKey, isMemberImageSlot } from './themeMemberImages';

export type ThemeAssetColumn = 'logo_object_key' | 'logo_symbol_object_key' | 'home_image_object_key';

export interface ThemeAssetKeys {
  themeId: string;
  slug: string;
  /** The owner's root: the gym's `storage_folder_prefix`, or `cordel` for a Base Theme. */
  folderPrefix: string;
  logoObjectKey: string | null;
  logoMime: string | null;
  logoSymbolObjectKey: string | null;
  homeImageObjectKey: string | null;
  memberImages: readonly { slot: string; object_key: string }[];
}

export type PlannedKeyMove = { themeId: string; fromKey: string; toKey: string } & (
  | { asset: ThemeAssetColumn; slot: null }
  | { asset: 'members_image'; slot: string }
);

export function planThemeAssetKeyMoves(theme: ThemeAssetKeys): PlannedKeyMove[] {
  const { themeId, slug, folderPrefix } = theme;
  const moves: PlannedKeyMove[] = [];
  const add = (asset: ThemeAssetColumn, fromKey: string | null, toKey: string) => {
    if (fromKey && fromKey !== toKey) moves.push({ themeId, asset, slot: null, fromKey, toKey });
  };

  if (theme.logoObjectKey) {
    // The extension is the validated MIME type's, as on upload; a row with no MIME (none is
    // expected) keeps the file name it has.
    const toKey = theme.logoMime
      ? buildThemeLogoKey(folderPrefix, themeId, slug, theme.logoMime)
      : `${buildThemeFolderPrefix(folderPrefix, themeId, slug)}/${THEME_LOGO_FOLDER}/${theme.logoObjectKey.split('/').pop()}`;
    add('logo_object_key', theme.logoObjectKey, toKey);
  }
  add('logo_symbol_object_key', theme.logoSymbolObjectKey, buildThemeLogoSymbolKey(folderPrefix, themeId, slug));
  add('home_image_object_key', theme.homeImageObjectKey, buildThemeHomeImageKey(folderPrefix, themeId, slug));

  for (const row of theme.memberImages) {
    if (!isMemberImageSlot(row.slot) || !row.object_key) continue;
    const toKey = buildThemeMemberImageKey(folderPrefix, themeId, slug, row.slot);
    if (row.object_key !== toKey) moves.push({ themeId, asset: 'members_image', slot: row.slot, fromKey: row.object_key, toKey });
  }
  return moves;
}
