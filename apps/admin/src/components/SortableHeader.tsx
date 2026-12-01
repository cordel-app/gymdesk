'use client';

import React from 'react';
import { ariaSort, sortIndicator, type ListSort } from '@/lib/listSort';
import { LIST_DIVIDER_COLOR } from './listChrome';

/**
 * #3697: the Billing Events header (#3638) as one component, for every list
 * whose headers sort — a `<table>`'s `<th>` and a card list's grid header cell
 * alike. The header keeps its own text: a sortable one is that text as a
 * button, with a triangle beside it only while it is the active column. It
 * declares no colour, border or fill of its own.
 */
export const sortHeaderButtonStyle: React.CSSProperties = {
  background: 'none', border: 'none', padding: 0, margin: 0,
  font: 'inherit', color: 'inherit', textAlign: 'inherit', cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap',
};

/** The Billing Events header's type: the `<th>` default, 14px bold, not uppercased. */
export const sortableHeaderTextStyle: React.CSSProperties = {
  fontSize: 14,
  fontWeight: 700,
  textTransform: 'none',
  letterSpacing: 'normal',
};

/**
 * A card list's header band dressed as the Billing Events header row: the same
 * type and the hairline under it. Spread over the band's own grid geometry
 * (its padding stays the band's, so the titles line up with the row cells).
 */
export const sortableHeaderBandStyle: React.CSSProperties = {
  ...sortableHeaderTextStyle,
  textAlign: 'left',
  borderBottom: `1px solid ${LIST_DIVIDER_COLOR}`,
  marginBottom: 8,
};

/**
 * One header's label: plain text when the column does not sort (or the host
 * passes no sort), else the clickable text and its triangle.
 */
export function SortableHeaderLabel<K extends string>({
  label, sortKey, sort, onSort,
}: {
  label: React.ReactNode;
  sortKey?: K | null;
  sort?: ListSort<K>;
  onSort?: (key: K) => void;
}) {
  if (sortKey == null || !sort || !onSort) return <>{label}</>;
  const indicator = sortIndicator(sort, sortKey);
  return (
    <button type="button" onClick={() => onSort(sortKey)} style={sortHeaderButtonStyle}>
      {label}
      {indicator && <span aria-hidden="true" style={{ fontSize: 10, marginLeft: 4 }}>{indicator}</span>}
    </button>
  );
}

/** `aria-sort` for the cell that holds a `SortableHeaderLabel`. */
export function headerAriaSort<K extends string>(sort: ListSort<K> | undefined, key: K | null | undefined) {
  if (!sort || key == null) return undefined;
  return ariaSort(sort, key);
}
