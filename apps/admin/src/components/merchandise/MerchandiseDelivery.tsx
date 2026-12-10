'use client';

// #4206 stage 2 — the one Deliver modal, Close Delivery confirmation and Delivery History of a
// bought Merchandise Product. Rendered by the Member card's Products list and by Home →
// Merchandise, so both entry points use the same workflow; the decisions are
// `lib/merchandiseDelivery.ts`' and the rules the API's.

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CrudModal } from '@/components/CrudModal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useApiClient } from '@/lib/apiClient';
import { formatGymDateTime } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { cardMutedTextStyle, cardSubLabelStyle, formControlStyle, formErrorStyle, formFieldLabelStyle } from '@/components/formChrome';
import {
  deliveryErrorKey, deliveryRequestBody, purchaseDeliveryPath, type DeliveryHistory, type DeliveryMode, type DeliveryQuantities,
} from '@/lib/merchandiseDelivery';

/**
 * The two delivery writes; each answers `null` on success or the `members` key of the refusal.
 * `deliverAt` / `closeAt` take the resource's delivery path (`purchaseDeliveryPath()` for a bought
 * purchase, `planGrantDeliveryPath()` for a plan grant, #4206 stage 4) — the bodies and the refusals
 * are the same for both.
 */
export function useMerchandiseDelivery() {
  const { apiFetch } = useApiClient();
  async function deliverAt(path: string, body: object): Promise<string | null> {
    try {
      await apiFetch(`${path}/deliveries`, { method: 'POST', body: JSON.stringify(body) });
      return null;
    } catch (e: any) { return deliveryErrorKey(e?.body?.code); }
  }
  async function closeAt(path: string, expectedDelivered: number): Promise<string | null> {
    try {
      await apiFetch(`${path}/delivery/close`, {
        method: 'POST', body: JSON.stringify({ expected_delivered_quantity: expectedDelivered }),
      });
      return null;
    } catch (e: any) { return deliveryErrorKey(e?.body?.code); }
  }
  return {
    deliverAt,
    closeAt,
    deliver: (memberId: number, purchaseId: number, body: object) => deliverAt(purchaseDeliveryPath(memberId, purchaseId), body),
    close: (memberId: number, purchaseId: number, expectedDelivered: number) =>
      closeAt(purchaseDeliveryPath(memberId, purchaseId), expectedDelivered),
  };
}

/** Deliver: Complete delivery (every remaining unit) or Partial delivery (a quantity ≤ remaining). */
export function DeliverModal({
  open, productName, quantities, busy, error, onCancel, onConfirm,
}: {
  open: boolean;
  productName: string;
  quantities: DeliveryQuantities | null;
  busy: boolean;
  /** A refusal key (`members`) from the last submission. */
  error: string | null;
  onCancel: () => void;
  onConfirm: (body: object) => void;
}) {
  const t = useTranslations('members');
  const [mode, setMode] = useState<DeliveryMode>('complete');
  const [quantity, setQuantity] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  useEffect(() => { if (open) { setMode('complete'); setQuantity(''); setLocalError(null); } }, [open]);
  if (!open || !quantities) return null;
  const submit = () => {
    const built = deliveryRequestBody(mode, quantity, quantities);
    if (!built.ok) { setLocalError(built.errorKey); return; }
    setLocalError(null);
    onConfirm(built.body);
  };
  const shownError = localError ?? error;
  const radio = (value: DeliveryMode, label: string) => (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
      <input type="radio" name="delivery-mode" value={value} checked={mode === value}
        onChange={() => { setMode(value); setLocalError(null); }} />
      {label}
    </label>
  );
  return (
    <CrudModal
      open
      title={t('delivery_deliver_title', { product: productName })}
      error={shownError ? t(shownError as any, { remaining: quantities.remaining_quantity }) : null}
      saving={busy}
      cancelLabel={t('add_product_cancel')}
      saveLabel={t('delivery_deliver_action')}
      onCancel={onCancel}
      onSave={submit}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-deliver-modal>
        <p style={{ ...cardMutedTextStyle, margin: 0 }}>
          {t('delivery_remaining_summary', { remaining: quantities.remaining_quantity, delivered: quantities.delivered_quantity })}
        </p>
        <div role="radiogroup" aria-label={t('delivery_deliver_action')} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {radio('complete', t('delivery_mode_complete', { count: quantities.remaining_quantity }))}
          {radio('partial', t('delivery_mode_partial'))}
        </div>
        {mode === 'partial' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={formFieldLabelStyle}>{t('delivery_quantity_label')}</span>
            <input
              type="number" min={1} max={quantities.remaining_quantity} step={1} required
              value={quantity} onChange={(e) => setQuantity(e.target.value)}
              style={{ ...formControlStyle, maxWidth: 160 }} data-delivery-quantity
            />
            <span style={cardMutedTextStyle}>{t('delivery_quantity_hint', { remaining: quantities.remaining_quantity })}</span>
          </label>
        )}
      </div>
    </CrudModal>
  );
}

/**
 * The Close Delivery confirmation, worded with the exact undelivered quantity. Cancel of a paid
 * Merchandise purchase still awaiting delivery asks this same confirmation (`confirmLabel` differs).
 */
export function CloseDeliveryDialog({
  open, productName, remaining, busy, confirmLabel, onConfirm, onCancel,
}: {
  open: boolean;
  productName: string;
  remaining: number;
  busy: boolean;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations('members');
  return (
    <ConfirmDialog
      open={open}
      title={t('delivery_close_title', { product: productName })}
      message={t('delivery_close_warning', { count: remaining })}
      question={t('delivery_close_question')}
      confirmLabel={confirmLabel ?? t('delivery_close_action')}
      cancelLabel={t('delivery_close_back')}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

/**
 * The Delivery History of one purchase or plan grant: its entries oldest first, then delivered /
 * remaining. A bought purchase is named by `memberId` + `purchaseId`; a plan grant by its `path`.
 */
export function DeliveryHistorySection({ memberId, purchaseId, path, reloadKey }: {
  memberId?: number; purchaseId?: number; path?: string; reloadKey?: unknown;
}) {
  const t = useTranslations('members');
  const { apiFetch } = useApiClient();
  const fmt = useGymFormatSettings();
  const [history, setHistory] = useState<DeliveryHistory | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    const base = path ?? purchaseDeliveryPath(memberId ?? 0, purchaseId ?? 0);
    apiFetch<DeliveryHistory>(`${base}/deliveries`)
      .then((h) => { if (live) setHistory(h); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId, purchaseId, path, reloadKey]);
  const when = (iso: string | null) => (iso ? formatGymDateTime(iso, fmt) : '—');
  return (
    <div style={{ padding: '6px 16px 10px' }} data-delivery-history>
      <div style={cardSubLabelStyle}>{t('delivery_history_title')}</div>
      {failed && <p style={formErrorStyle}>{t('delivery_history_error')}</p>}
      {!failed && !history && <p style={cardMutedTextStyle}>{t('delivery_history_loading')}</p>}
      {history && (
        <>
          {history.entries.length === 0
            ? <p style={{ ...cardMutedTextStyle, margin: '4px 0' }}>{t('delivery_history_empty')}</p>
            : (
              <ul style={{ listStyle: 'none', padding: 0, margin: '4px 0', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {history.entries.map((e) => (
                  <li key={e.id} data-delivery-entry={e.entry_type} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
                    <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{when(e.created_at)}</span>
                    <strong>
                      {e.entry_type === 'delivery'
                        ? t('delivery_entry_delivered', { count: e.quantity ?? 0 })
                        : t('delivery_entry_closed', { count: e.undelivered_quantity ?? 0 })}
                    </strong>
                    {e.created_by && <span style={cardMutedTextStyle}>{e.created_by}</span>}
                  </li>
                ))}
              </ul>
            )}
          <p style={{ ...cardMutedTextStyle, margin: '4px 0 0' }} data-delivery-totals>
            {t('delivery_totals', {
              delivered: history.delivered_quantity, purchased: history.purchased_quantity, remaining: history.remaining_quantity,
            })}
          </p>
        </>
      )}
    </div>
  );
}

/** The outline a Merchandise row wears when a link (Home → Merchandise's View) focused it. */
export const merchandiseFocusOutline: React.CSSProperties = { outline: '2px solid var(--brand, #6c63ff)', outlineOffset: -2, borderRadius: 6 };
