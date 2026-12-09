// #4176 — the language a billing document names one Plan or Product line in.
import { describe, expect, it } from 'vitest';
import { documentLineName } from '../domain/documentLineNames';

const ORDER = ['en', 'es', 'ca'];

describe('documentLineName (#4176)', () => {
  it("uses the document's (member's preferred) language when that translation exists", () => {
    expect(documentLineName({ en: 'Locker', es: 'Taquilla', ca: 'Taquilla CA' }, 'es', ORDER)).toBe('Taquilla');
  });

  it('falls back to English when the preferred translation is missing or blank', () => {
    expect(documentLineName({ en: 'Towel', ca: 'Tovallola' }, 'es', ORDER)).toBe('Towel');
    expect(documentLineName({ en: 'Towel', es: '  ' }, 'es', ORDER)).toBe('Towel');
  });

  it('falls back to the first other available language when English is missing too', () => {
    expect(documentLineName({ fr: 'Serviette', ca: 'Tovallola' }, 'es', ORDER)).toBe('Tovallola');
    expect(documentLineName({ fr: 'Serviette' }, 'es', ORDER)).toBe('Serviette');
  });

  it('answers null when no language holds a name', () => {
    expect(documentLineName({ en: '', es: null }, 'es', ORDER)).toBeNull();
  });

  it('resolves each line on its own', () => {
    const lines = [{ en: 'Locker', es: 'Taquilla' }, { en: 'Towel', ca: 'Tovallola' }, { ca: 'Pla Or' }];
    expect(lines.map((n) => documentLineName(n, 'es', ORDER))).toEqual(['Taquilla', 'Towel', 'Pla Or']);
  });
});
