'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FilterBar, FilterField, filterButtonStyle, filterControlStyle } from '@/components/FilterBar';
import { cardHintStyle, formCheckboxLabelStyle } from '@/components/formChrome';
import {
  type TransferItem,
  allMatchingSelected,
  filterTransferItems,
  toggleAllMatching,
} from '@/lib/entityTransfer';

/**
 * #4029 — the inline item selection of Cordel → Export / Import: the Base
 * Exercises import modal's interaction (a search over the list, Select all for
 * the rows the search matches, the selected count, one checkbox per row) drawn
 * inline on the page for whichever entity type is chosen. It filters and
 * selects; what the selection is used for is the page's.
 *
 * The selection lives with the page (keyed by slug), so changing the search
 * never drops a ticked item, exactly as the modal keeps its selection across
 * filters.
 */
export function TransferItemSelection({
  items,
  selected,
  onChange,
  disabled,
  loading,
  emptyText,
}: {
  items: TransferItem[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  disabled?: boolean;
  loading?: boolean;
  emptyText: string;
}) {
  const t = useTranslations('transfer');
  const [query, setQuery] = useState('');
  const matching = useMemo(() => filterTransferItems(items, query), [items, query]);
  const allSelected = allMatchingSelected(matching, selected);

  function toggle(slug: string) {
    const next = new Set(selected);
    if (next.has(slug)) next.delete(slug); else next.add(slug);
    onChange(next);
  }

  return (
    <div>
      <div
        aria-live="polite"
        style={{ fontSize: 16, fontWeight: 700, margin: '4px 0 12px' }}
      >
        {t('selected_count', { count: selected.size })}
      </div>

      <FilterBar style={{ marginBottom: 10 }}>
        <FilterField label={t('search')} htmlFor="transfer-item-search">
          <input
            id="transfer-item-search"
            type="search"
            value={query}
            placeholder={t('search_placeholder')}
            onChange={(e) => setQuery(e.target.value)}
            style={{ ...filterControlStyle, minWidth: 260 }}
          />
        </FilterField>
        <button
          type="button"
          style={{ ...filterButtonStyle, opacity: disabled || selected.size === 0 ? 0.5 : 1 }}
          disabled={disabled || selected.size === 0}
          onClick={() => onChange(new Set())}
        >
          {t('clear_selection')}
        </button>
      </FilterBar>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 6 }}>
        <label style={formCheckboxLabelStyle}>
          <input
            type="checkbox"
            checked={allSelected}
            disabled={disabled || matching.length === 0}
            onChange={() => onChange(toggleAllMatching(matching, selected))}
          />
          {t('select_all_matching')}
        </label>
        <span style={{ fontSize: 13, color: 'var(--gd-text-muted, #6b7280)' }}>
          {t('matching_count', { shown: matching.length, total: items.length })}
        </span>
      </div>

      <div
        style={{
          maxHeight: 420,
          overflowY: 'auto',
          border: '1px solid var(--gd-card-border, #eee)',
          borderRadius: 8,
          padding: '0 12px',
        }}
      >
        {loading && <p style={{ ...cardHintStyle, margin: '10px 0' }}>{t('loading_items')}</p>}
        {!loading && matching.length === 0 && (
          <p style={{ ...cardHintStyle, margin: '10px 0' }}>{items.length === 0 ? emptyText : t('no_matching_items')}</p>
        )}
        {!loading && matching.map((item) => (
          <label
            key={item.slug}
            style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0',
              borderBottom: '1px solid var(--gd-card-border, #eee)',
              cursor: disabled ? 'default' : 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={selected.has(item.slug)}
              disabled={disabled}
              onChange={() => toggle(item.slug)}
            />
            <span style={{ flex: 1, fontSize: 14, fontWeight: 500 }}>{item.label}</span>
            {item.label !== item.slug && (
              <span style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)' }}>{item.slug}</span>
            )}
          </label>
        ))}
      </div>
    </div>
  );
}
