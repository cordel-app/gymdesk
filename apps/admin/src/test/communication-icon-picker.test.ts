// #3563 — the icon picker's grid: 35 cells in a fixed 5 × 7 (#4382), "no icon" first,
// a label key for every cell and arrow-key movement that stays in the grid.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ICON_GRID_CELLS, ICON_GRID_COLUMNS, ICON_GRID_ROWS, iconGridIndex, iconLabelKey, moveIconGridIndex,
} from '@/lib/communicationIconPicker';

describe('communication icon picker grid', () => {
  it('is 35 cells in 7 rows of 5, the no-icon choice first', () => {
    expect(ICON_GRID_COLUMNS * ICON_GRID_ROWS).toBe(35);
    expect(ICON_GRID_CELLS).toHaveLength(35);
    expect(ICON_GRID_CELLS[0]).toBeNull();
    expect(ICON_GRID_CELLS[1]).toBe('info');
  });

  it('names every cell in all three locales', () => {
    for (const loc of ['en', 'es', 'ca']) {
      const msgs = JSON.parse(readFileSync(resolve(__dirname, `../../locales/base/${loc}.json`), 'utf8'));
      for (const id of ICON_GRID_CELLS) expect(typeof msgs.communication_icons[iconLabelKey(id)]).toBe('string');
      expect(msgs.communication_icons.none).toBeTruthy();
    }
  });

  it('maps a value to its cell, none or unknown to the first', () => {
    expect(iconGridIndex(null)).toBe(0);
    expect(iconGridIndex('rocket')).toBe(0);
    expect(iconGridIndex('warning')).toBe(2);
  });

  it('moves with the arrows and Home/End without leaving the grid', () => {
    expect(moveIconGridIndex(0, 'ArrowRight')).toBe(1);
    expect(moveIconGridIndex(34, 'ArrowRight')).toBe(0);
    expect(moveIconGridIndex(0, 'ArrowLeft')).toBe(34);
    expect(moveIconGridIndex(2, 'ArrowDown')).toBe(7);
    expect(moveIconGridIndex(22, 'ArrowDown')).toBe(27);
    expect(moveIconGridIndex(32, 'ArrowDown')).toBe(32);
    expect(moveIconGridIndex(7, 'ArrowUp')).toBe(2);
    expect(moveIconGridIndex(3, 'ArrowUp')).toBe(3);
    expect(moveIconGridIndex(12, 'Home')).toBe(0);
    expect(moveIconGridIndex(12, 'End')).toBe(34);
    expect(moveIconGridIndex(12, 'a')).toBeNull();
  });
});
