'use client';

import { useState, type CSSProperties } from 'react';
import { memberTheme, primaryButtonStyle, secondaryButtonStyle } from '@/lib/memberChrome';
import { ImagePreviewButton } from './ImagePreview';
import { InitialsAvatar } from './InitialsAvatar';

/**
 * #2426 — the body of an **Add Plan** card beyond its name and price: Billing &
 * Duration, the Products the plan carries, the pre-paid commitment end, the
 * Initial Payment and the two-cycle Billing Event Simulation (collapsed until
 * asked for). Like `MemberPlanCatalogue` it resolves nothing: every string
 * arrives translated and every figure formatted by the page, which got them
 * from the server's engine (`memberPlanOverview.ts` on the API), so it calls
 * no `t()`, computes no money and spells no colour (#983).
 */

export interface PlanOverviewProduct {
  key: string;
  name: string;
  /** *Mandatory* / *Optional*. */
  requirement: string;
  /** *2 ×* — the quantity, pre-composed. */
  detail: string;
  /**
   * #3504 — how the item is provided: *Recurring* / *One-off*, and *Access:
   * Personal Training*. #4200: either part `null` draws no line — the kind when
   * the quantity line already names the frequency, the access when there is none.
   */
  provision?: { kind: string | null; access: string | null } | null;
  regularLabel: string;
  /** #4200 — `null` when it equals the final price (only the final price is shown). */
  regular: string | null;
  /** #4200 — the benefit actually applied; `null` draws no line (never *No benefit*). */
  benefit: string | null;
  finalLabel: string;
  final: string;
  /** #2495 — circular thumbnail; `null` draws the placeholder. */
  imageUrl?: string | null;
  imageFullUrl?: string | null;
  /**
   * #4042 — the optional Product's Add / Remove control (the summary's own, on
   * the same selection); absent for a mandatory one.
   */
  optionalToggle?: OptionalToggle | null;
  placeholder?: string;
}

/** #4042 — one optional Product's Add / Remove state, already labelled. */
export interface OptionalToggle { added: boolean; label: string; onToggle: () => void }

/** #4042 — the Add / Remove button, one look for the plan summary and the details. */
export function OptionalToggleButton({ toggle }: { toggle: OptionalToggle }) {
  return (
    <button
      type="button" aria-pressed={toggle.added} data-optional-toggle={toggle.added ? 'remove' : 'add'}
      style={{ ...(toggle.added ? secondaryButtonStyle : primaryButtonStyle), padding: '3px 10px', fontSize: 12.5, flexShrink: 0 }}
      onClick={(e) => { e.stopPropagation(); toggle.onToggle(); }}
    >
      {toggle.label}
    </button>
  );
}

export interface PlanOverviewSimulationDate {
  key: string;
  date: string;
  total: string;
  lines: { key: string; label: string; amount: string; note?: string | null }[];
}

export interface PlanOverviewView {
  durationHeading: string;
  durationRows: { label: string; value: string }[];
  productsHeading: string;
  products: PlanOverviewProduct[];
  prepaid?: { label: string; value: string } | null;
  /** #4042 — `note` is *(incl. optionals)* while the amount carries a selected optional. */
  initial?: { label: string; value: string; note?: string | null } | null;
  simulationHeading: string;
  simulationToggleLabel: string;
  simulation: PlanOverviewSimulationDate[];
}

export function MemberPlanOverview({ view }: { view: PlanOverviewView }) {
  return (
    <div>
      <PlanOverviewDuration view={view} />
      <PlanOverviewProducts view={view} />
      <PlanOverviewTail view={view} />
    </div>
  );
}

/** #4200 — Billing & Duration, the plan's own details. */
export function PlanOverviewDuration({ view }: { view: PlanOverviewView }) {
  if (view.durationRows.length === 0) return null;
  return (
    <div style={styles.block}>
      <span style={styles.heading}>{view.durationHeading}</span>
      {view.durationRows.map((r) => (
        <div key={r.label} style={styles.row}><span style={styles.muted}>{r.label}</span><span>{r.value}</span></div>
      ))}
    </div>
  );
}

/** #4200 — *Included Products and Services*, one row per item the plan carries. */
export function PlanOverviewProducts({ view }: { view: PlanOverviewView }) {
  if (view.products.length === 0) return null;
  return (
    <div style={styles.block} data-plan-included-products>
      <span style={styles.heading}>{view.productsHeading}</span>
      {view.products.map((p) => (
        <div key={p.key} style={styles.productRow}>
          <span style={styles.thumb}>
            {p.imageUrl ? (
              <ImagePreviewButton src={p.imageFullUrl ?? p.imageUrl} alt={p.name} title={p.name}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.imageUrl} alt={p.name} style={styles.thumbImg} />
              </ImagePreviewButton>
            ) : <InitialsAvatar name={p.name} size={40} />}
          </span>
          <div style={{ ...styles.product, flex: 1, minWidth: 0 }}>
            <div style={styles.row}>
              <span style={styles.strong}>{p.name}</span>
              <span style={styles.muted}>{p.requirement}</span>
            </div>
            {p.optionalToggle && (
              <div style={styles.toggleRow}><OptionalToggleButton toggle={p.optionalToggle} /></div>
            )}
            <span style={styles.muted}>{p.detail}</span>
            {p.provision?.kind && <span style={styles.wrapMuted} data-plan-item-kind>{p.provision.kind}</span>}
            {p.provision?.access && <span style={styles.wrapMuted} data-plan-item-access>{p.provision.access}</span>}
            {p.regular != null && (
              <div style={styles.row}><span style={styles.muted}>{p.regularLabel}</span><span>{p.regular}</span></div>
            )}
            {p.benefit && <div style={styles.row}><span style={styles.muted}>{p.benefit}</span></div>}
            <div style={styles.row}><span style={styles.muted}>{p.finalLabel}</span><span style={styles.strong}>{p.final}</span></div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** #4200 — the pre-paid commitment, the Initial Payment (when given) and the simulation. */
export function PlanOverviewTail({ view, hideInitial = false }: { view: PlanOverviewView; hideInitial?: boolean }) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return (
    <>
      {view.prepaid && (
        <div style={styles.block}>
          <div style={styles.row}><span style={styles.muted}>{view.prepaid.label}</span><span>{view.prepaid.value}</span></div>
        </div>
      )}
      {view.initial && !hideInitial && (
        <div style={styles.block}>
          <div style={styles.row}><span style={styles.heading}>{view.initial.label}</span><span style={styles.strong}>{view.initial.value}</span></div>
          {view.initial.note && <div style={{ ...styles.row, justifyContent: 'flex-end' }}><span style={styles.muted} data-incl-optionals>{view.initial.note}</span></div>}
        </div>
      )}
      {view.simulation.length > 0 && (
        <div style={styles.block}>
          <button type="button" style={styles.toggle} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? '▾' : '▸'} {view.simulationToggleLabel}
          </button>
          {open && view.simulation.map((d) => (
            <div key={d.key} style={styles.product}>
              <button
                type="button" style={styles.toggle} aria-expanded={!!expanded[d.key]}
                onClick={() => setExpanded((s) => ({ ...s, [d.key]: !s[d.key] }))}
              >
                <span>{expanded[d.key] ? '▾' : '▸'} {d.date}</span><span style={styles.strong}>{d.total}</span>
              </button>
              {expanded[d.key] && d.lines.map((l) => (
                <div key={l.key} style={styles.row}>
                  <span style={styles.muted}>{l.label}{l.note ? ` · ${l.note}` : ''}</span><span>{l.amount}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

const styles: Record<string, CSSProperties> = {
  block: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 10, paddingTop: 10, borderTop: `1px solid ${memberTheme.separator}`, fontSize: 13, color: memberTheme.text },
  heading: { fontSize: 11, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase', color: memberTheme.textMuted },
  row: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' },
  product: { display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 0' },
  productRow: { display: 'flex', alignItems: 'flex-start', gap: 10 },
  thumb: { width: 40, height: 40, flexShrink: 0, borderRadius: '50%', overflow: 'hidden', display: 'block', marginTop: 6 },
  thumbImg: { width: 40, height: 40, objectFit: 'contain', borderRadius: '50%', display: 'block', background: memberTheme.surface },
  toggleRow: { display: 'flex', margin: '2px 0' },
  muted: { color: memberTheme.textSecondary },
  wrapMuted: { color: memberTheme.textSecondary, overflowWrap: 'anywhere' },
  strong: { fontWeight: 600, fontVariantNumeric: 'tabular-nums' },
  toggle: { display: 'flex', justifyContent: 'space-between', gap: 10, width: '100%', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 13, color: memberTheme.text, textAlign: 'left' },
};
