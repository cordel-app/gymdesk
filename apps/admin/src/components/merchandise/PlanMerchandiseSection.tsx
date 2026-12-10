'use client';

/**
 * #4206 stage 4 — the Merchandise a Membership Plan includes, inside the plan's card.
 *
 * One row per grant (`plan_merchandise_grants`): each beneficiary's own entitlement, with its own
 * quantity, Delivery Status and Delivery History. Deliver and Close Delivery are the bought
 * Merchandise Product's own modal and confirmation (`MerchandiseDelivery.tsx`), sent to the grant's
 * routes (`/plan-merchandise/:id`); a delivery here touches that grant alone. The rules are the API's.
 *
 * Delivery is an operational action, not a configuration edit, so it is offered whatever the card's
 * Edit mode (as the Products list's `⋮ → Deliver` is), behind the Members write the routes check.
 * A plan with no Merchandise grant — or a caller the read refuses — renders no section at all.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CardSection } from '@/components/CardSection';
import { StatusBadge } from '@/components/StatusBadge';
import { primaryBtnSmall } from '@/components/ui';
import { cardMutedTextStyle, cardExpandToggleStyle, formErrorStyle, secondaryBtnSmall } from '@/components/formChrome';
import { useApiClient } from '@/lib/apiClient';
import { useModuleAccess } from '@/lib/useModuleAccess';
import {
  deliveredOverTotal, deliveryBadgeStatus, deliveryMenu, deliveryStatusLabelKey, isDeliveryStatus,
  planGrantDeliveryPath, type PlanMerchandiseGrant,
} from '@/lib/merchandiseDelivery';
import {
  CloseDeliveryDialog, DeliverModal, DeliveryHistorySection, merchandiseFocusOutline, useMerchandiseDelivery,
} from '@/components/merchandise/MerchandiseDelivery';

export function PlanMerchandiseSection({ assignmentId, label, focusGrantId = null, onChanged }: {
  assignmentId: number;
  /** The section heading, resolved by the card (`assigned_plans_page.section_merchandise`). */
  label: string;
  /** A grant a link asked to focus (Home → Merchandise's View): its history opens and it is scrolled to. */
  focusGrantId?: number | null;
  onChanged?: () => void;
}) {
  const t = useTranslations('members');
  const { apiFetch } = useApiClient();
  const { canWrite, readOnlyTitle } = useModuleAccess('MEMBERS', 'membership.members');
  const writes = useMerchandiseDelivery();
  const [grants, setGrants] = useState<PlanMerchandiseGrant[] | null>(null);
  const [openHistory, setOpenHistory] = useState<Set<number>>(new Set(focusGrantId != null ? [focusGrantId] : []));
  const [historyKey, setHistoryKey] = useState(0);
  const [delivering, setDelivering] = useState<PlanMerchandiseGrant | null>(null);
  const [closing, setClosing] = useState<PlanMerchandiseGrant | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ grants: PlanMerchandiseGrant[] }>(`/plan-merchandise?user_membership_id=${assignmentId}`);
      setGrants(res.grants ?? []);
    } catch {
      setGrants([]);
    }
  }, [apiFetch, assignmentId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (focusGrantId == null || !grants?.some((g) => g.id === focusGrantId)) return;
    setOpenHistory((prev) => (prev.has(focusGrantId) ? prev : new Set(prev).add(focusGrantId)));
    const el = document.getElementById(`plan-merchandise-${focusGrantId}`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusGrantId, grants]);

  if (!grants || grants.length === 0) return null;

  const refresh = () => { setHistoryKey((k) => k + 1); load(); onChanged?.(); };

  async function submitDelivery(body: object) {
    if (!delivering || busy) return;
    setBusy(true);
    const errKey = await writes.deliverAt(planGrantDeliveryPath(delivering.id), body);
    setBusy(false);
    if (errKey) { setError(errKey); if (errKey === 'delivery_error_changed') load(); return; }
    setDelivering(null);
    refresh();
  }

  async function confirmClose() {
    if (!closing || busy) return;
    setBusy(true);
    const errKey = await writes.closeAt(planGrantDeliveryPath(closing.id), closing.delivered_quantity);
    setBusy(false);
    setClosing(null);
    if (errKey) { setError(errKey); load(); return; }
    refresh();
  }

  const toggleHistory = (id: number) => setOpenHistory((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <CardSection label={label}>
      {error && !delivering && <p role="alert" style={{ ...formErrorStyle, margin: '0 0 6px' }}>{t(error as any, { remaining: 0 })}</p>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} data-plan-merchandise>
        {grants.map((g) => {
          const statusKey = deliveryStatusLabelKey(g.delivery_status);
          const menu = deliveryMenu(g.delivery_status);
          const historyOpen = openHistory.has(g.id);
          return (
            <div key={g.id} id={`plan-merchandise-${g.id}`} data-plan-merchandise-grant={g.id}
              style={focusGrantId === g.id ? merchandiseFocusOutline : undefined}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '4px 0' }}>
                <button type="button" style={cardExpandToggleStyle} aria-expanded={historyOpen}
                  aria-label={t('delivery_history_title')} onClick={() => toggleHistory(g.id)}>
                  {historyOpen ? '▾' : '▸'}
                </button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{g.product_name}</div>
                  <div style={cardMutedTextStyle}>
                    {g.member_name ?? '—'}
                    {g.grant_origin === 'promotion' && ` · ${t('delivery_granted_by_promotion', { name: g.promotion_name ?? '—' })}`}
                  </div>
                </div>
                <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{deliveredOverTotal(g)}</strong>
                {statusKey && isDeliveryStatus(g.delivery_status) && (
                  <StatusBadge status={deliveryBadgeStatus(g.delivery_status)} label={t(statusKey as any)} />
                )}
                {menu.deliver && (
                  <button type="button" style={primaryBtnSmall()} data-plan-merchandise-deliver={g.id}
                    disabled={!canWrite || menu.deliver === 'disabled'}
                    title={!canWrite ? readOnlyTitle : menu.deliver === 'disabled' ? t('delivery_completed_hint') : undefined}
                    onClick={() => { setError(null); setDelivering(g); }}>{t('delivery_deliver_action')}</button>
                )}
                {menu.close && (
                  <button type="button" style={secondaryBtnSmall} data-plan-merchandise-close={g.id}
                    disabled={!canWrite} title={!canWrite ? readOnlyTitle : undefined}
                    onClick={() => { setError(null); setClosing(g); }}>{t('delivery_close_action')}</button>
                )}
              </div>
              {historyOpen && <DeliveryHistorySection path={planGrantDeliveryPath(g.id)} reloadKey={historyKey} />}
            </div>
          );
        })}
      </div>

      <DeliverModal
        open={delivering != null}
        productName={delivering?.product_name ?? ''}
        quantities={delivering}
        busy={busy}
        error={error}
        onCancel={() => setDelivering(null)}
        onConfirm={submitDelivery}
      />
      <CloseDeliveryDialog
        open={closing != null}
        productName={closing?.product_name ?? ''}
        remaining={closing?.remaining_quantity ?? 0}
        busy={busy}
        onConfirm={confirmClose}
        onCancel={() => setClosing(null)}
      />
    </CardSection>
  );
}
