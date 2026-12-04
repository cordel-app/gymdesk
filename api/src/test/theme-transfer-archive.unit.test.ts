// #3917: the archive the Admin builds for a Base Theme carries the theme's slug and no database
// id. In the API suite because CI runs `npm test` in `api/` only; the Admin's own
// `entity-transfer.test.ts` covers the rest of the archive.
import { describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { buildArchive, imageSlotsToRemove, readArchive } from '../../../apps/admin/src/lib/entityTransfer';

const SOURCE_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const record = {
  slug: 'ocean-dark',
  data: { name: 'Ocean Dark', tokens: { v: 4 } },
  images: {
    logo: `https://cdn.example/cordel/themes/${SOURCE_ID}-ocean-dark/logo/logo.png`,
    home_image: null,
  },
};
const zip = buildArchive(
  ['base_themes'],
  [{ type: 'base_themes', record, images: { logo: { bytes: new Uint8Array([1, 2]), extension: 'png' } } }],
  new Date('2026-12-04T10:00:00Z'),
);

describe('a Base Theme archive (#3917)', () => {
  it('names every file by the slug and holds the source database id nowhere', () => {
    const files = unzipSync(zip);
    expect(Object.keys(files).sort()).toEqual(['base_themes/ocean-dark.json', 'images/base_themes/ocean-dark-logo.png', 'manifest.json']);
    for (const [path, bytes] of Object.entries(files)) {
      expect(path).not.toContain(SOURCE_ID);
      if (path.endsWith('.json')) expect(new TextDecoder().decode(bytes)).not.toContain(SOURCE_ID);
    }
  });

  it('reads an empty slot back as a removal for the import to send', () => {
    const [entity] = readArchive(zip, ['base_themes']).entities;
    expect(entity.slug).toBe('ocean-dark');
    expect(imageSlotsToRemove(entity)).toEqual(['home_image']);
  });
});
