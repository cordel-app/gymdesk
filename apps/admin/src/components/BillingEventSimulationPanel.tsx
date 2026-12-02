'use client';

// #2470 — the Billing Event Simulation section, one layout for every host:
// the chart directly under the section heading and the "Billing Simulation
// Details" collapsible (collapsed by default) right below it. The chart and the
// details read the same simulation; nothing is recomputed or fetched here.
// #3769 — the "Show €0 billing events" choice filters the details list only:
// the chart always plots every period, €0.00 ones included (#1951's rule), so
// toggling it never changes the chart. The panel's accordion is the
// only one: the details render with `collapsible={false}` (#2627), so they do
// not draw a second, nested "Billing Simulation Details" accordion.

import React, { ReactNode, useState } from 'react';

import { BillingEventSimulation } from './BillingEventSimulation';
import { BillingEventSimulationChart } from './BillingEventSimulationChart';
import { CardSectionHeader } from './CardSectionHeader';
import type { BillingEventSimulationData } from '@/lib/billingEventSimulation';

type Translate = (key: string, values?: Record<string, string | number>) => string;

export function BillingEventSimulationPanel({
  simulation, chartSimulation, t, formatDate, cycleNote, zeroToggle, continuousMonths,
  detailsTitle, hideDetails,
}: {
  simulation: BillingEventSimulationData | null | undefined;
  /** The unfiltered simulation the chart plots, when the host filters the details. */
  chartSimulation?: BillingEventSimulationData | null;
  t: Translate;
  formatDate: (date: string) => string;
  cycleNote?: ReactNode;
  /** Offer the €0 toggle inside the details (it never reaches the chart, #3769). */
  zeroToggle?: boolean;
  continuousMonths?: boolean;
  /** The details heading, already worded by the host. */
  detailsTitle: string;
  /** #3028 — render the chart alone (the Save & Pay modal repeats no details). */
  hideDetails?: boolean;
}) {
  const [showZero, setShowZero] = useState(false);
  const [open, setOpen] = useState(false);
  return (
    <div>
      <BillingEventSimulationChart
        simulation={chartSimulation ?? simulation}
        showZero
        continuousMonths={continuousMonths}
        t={t}
        formatDate={formatDate}
      />
      {!hideDetails && <div style={{ marginTop: 12 }}>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          style={{ all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
        >
          <span aria-hidden="true" style={{ color: '#888', fontSize: 11, width: 10 }}>{open ? '▾' : '▸'}</span>
          <CardSectionHeader title={detailsTitle} />
        </button>
      </div>}
      {!hideDetails && open && (
        <BillingEventSimulation
          simulation={simulation}
          collapsible={false}
          zeroToggle={zeroToggle}
          showZero={showZero}
          onShowZeroChange={setShowZero}
          cycleNote={cycleNote}
          t={t}
          formatDate={formatDate}
        />
      )}
    </div>
  );
}
