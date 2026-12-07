// #3989: how a dragged (possibly filtered) list becomes stored positions.
import { describe, expect, it } from 'vitest';
import { reorderPositions } from '../domain/displayOrder';

const rows = [
  { id: 1, position: 1 }, { id: 2, position: 2 }, { id: 3, position: 3 }, { id: 4, position: 4 },
];

describe('reorderPositions', () => {
  it('writes the whole list\'s new order into positions 1..n', () => {
    const r = reorderPositions(rows, [3, 1, 2, 4]);
    expect(r).toEqual({ kind: 'ok', updates: [{ id: 3, position: 1 }, { id: 1, position: 2 }, { id: 2, position: 3 }] });
  });

  it('keeps a subset inside its own slots and leaves the other rows alone', () => {
    // Rows 1, 3 and 4 shown (row 2 filtered out); 4 dragged to the top.
    const r = reorderPositions(rows, [4, 1, 3]);
    expect(r).toEqual({ kind: 'ok', updates: [{ id: 4, position: 1 }, { id: 1, position: 3 }, { id: 3, position: 4 }] });
  });

  it('writes nothing when the order is unchanged', () => {
    expect(reorderPositions(rows, [1, 2, 3, 4])).toEqual({ kind: 'ok', updates: [] });
  });

  it('spreads rows that shared a position onto distinct slots', () => {
    const r = reorderPositions([{ id: 7, position: 0 }, { id: 8, position: 0 }], [8, 7]);
    expect(r).toEqual({ kind: 'ok', updates: [{ id: 7, position: 1 }] });
  });

  it('accepts numeric strings and refuses anything else', () => {
    expect(reorderPositions(rows, ['2', '1']).kind).toBe('ok');
    for (const bad of [[], 'x', [1, 1], [1, 99], [0], [1.5], [null]]) {
      expect(reorderPositions(rows, bad).kind).toBe('error');
    }
  });
});
