'use client';

// #4896 — Change payment method on a scheduled Billing Event. Opening it reads the
// event, its current method and the methods it may be moved to; choosing one is page
// state. Only **Accept** sends a request, once, and **Cancel** sends nothing. The API
// decides again whether the event is still scheduled and the method usable. Nothing is
// charged here.

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiErrorMessage, useApiClient } from '@/lib/apiClient';
import { CrudModal } from '@/components/CrudModal';
import { headlineAmount } from '@/components/PaymentModal';
import { cardHintStyle, cardSectionLabelStyle, formControlStyle } from '@/components/formChrome';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import { paymentModalAmountLabel } from '@/lib/paymentModal';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { fmtDate } from './BillingEventExpandedRow';
import {
  acceptableMethodChange, changeMethodErrorKey, changeMethodRequest, type EventPaymentMethodOption,
} from './paymentActions';

type MethodView = Omit<EventPaymentMethodOption, 'available' | 'reason'>;

interface MethodRead {
  name: string | null;
  amount: string | null;
  billing_date: string | null;
  current: MethodView;
  options: EventPaymentMethodOption[];
}

export function ChangePaymentMethodModal({ billingEventId, name, amount, onClose, onDone, onStale }: {
  billingEventId: number;
  /** The list's name and amount, shown until the read answers. */
  name: string;
  amount: string | number | null;
  onClose: () => void;
  onDone: () => void;
  /** The event is no longer scheduled: the list behind is out of date. */
  onStale: () => void;
}) {
  const t = useTranslations('billing_events_page');
  const { apiFetch } = useApiClient();
  const fmt = useGymFormatSettings();
  const [read, setRead] = useState<MethodRead | null>(null);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageOpen, setImageOpen] = useState(false);
  const inFlight = useRef(false);

  const label = (m: Pick<MethodView, 'code' | 'name'>) => (m.code === 'automated' ? t('method_automated') : m.name ?? m.code);

  function fail(err: any) {
    const key = changeMethodErrorKey(err?.body?.error);
    setError(key ? t(key) : apiErrorMessage(err) ?? t('action_error'));
    if (key === 'change_method_not_scheduled') onStale();
  }

  useEffect(() => {
    let cancelled = false;
    apiFetch<MethodRead>(`/payments/billing-events/${billingEventId}/payment-method`)
      .then((r) => { if (!cancelled) setRead(r); })
      .catch((err) => { if (!cancelled) fail(err); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billingEventId]);

  const chosen = acceptableMethodChange(read?.options ?? [], read?.current.code ?? null, selected, busy);

  async function accept() {
    if (inFlight.current || !chosen) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const req = changeMethodRequest(billingEventId, chosen.code);
      await apiFetch(req.path, { method: 'PUT', body: JSON.stringify(req.body) });
      onDone();
    } catch (err) {
      fail(err);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <CrudModal
        open
        title={t('change_method_title')}
        headerAside={(
          <div aria-label={t('col_amount')} title={t('col_amount')} style={headlineAmount}>
            {paymentModalAmountLabel(read?.amount ?? amount, fmt)}
          </div>
        )}
        error={error}
        saving={busy}
        saveDisabled={!chosen}
        cancelLabel={t('change_method_cancel')}
        saveLabel={busy ? t('modal_working') : t('modal_accept')}
        onCancel={() => { if (!busy) onClose(); }}
        onSave={accept}
        scrollBody
      >
        <p style={{ margin: '0 0 12px', fontSize: 14, lineHeight: 1.5 }}>{t('change_method_intro')}</p>
        {!read && !error && <p style={cardHintStyle}>{t('pay_now_loading')}</p>}
        {read && (
          <>
            <ul style={{ margin: '0 0 16px', paddingLeft: 20, fontSize: 14, lineHeight: 1.6 }}>
              <li>
                <strong>{read.name ?? name}</strong>
                {read.billing_date && <> · {t('col_date')}: {fmtDate(read.billing_date, fmt)}</>}
              </li>
              <li style={{ marginTop: 6 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, verticalAlign: 'middle' }}>
                  {t('change_method_current')}:
                  <button
                    type="button"
                    onClick={() => setImageOpen(true)}
                    aria-label={t('change_method_image_open')}
                    title={t('change_method_image_open')}
                    style={{ padding: 0, border: 'none', background: 'none', borderRadius: '50%', cursor: 'zoom-in', display: 'inline-flex' }}
                  >
                    <MethodThumbnail method={read.current} label={label(read.current)} />
                  </button>
                  <strong>{label(read.current)}</strong>
                </span>
              </li>
            </ul>
            <MethodDropdown
              label={t('change_method_new')}
              placeholder={t('pay_now_method_choose')}
              options={read.options.filter((o) => o.code !== read.current.code)}
              value={selected}
              onChange={setSelected}
              disabled={busy}
              optionLabel={label}
              unavailableText={(o) => t(o.reason === 'monei_token_missing' ? 'pay_now_method_no_token' : 'pay_now_method_unavailable')}
            />
            <p style={{ ...cardHintStyle, marginTop: 8 }}>{t('change_method_hint')}</p>
          </>
        )}
      </CrudModal>
      <ProfessionalServiceImageModal
        target={imageOpen && read ? { name: label(read.current), imageUrl: read.current.image_url, description: read.current.description } : null}
        onClose={() => setImageOpen(false)}
        closeLabel={t('modal_close')}
        noImageLabel={t('change_method_no_image')}
      />
    </>
  );
}

/** A method's catalogue image in a circle; its initial when the catalogue has none. */
function MethodThumbnail({ method, label }: { method: Pick<MethodView, 'image_url' | 'image_thumbnail_url'>; label: string }) {
  const src = method.image_thumbnail_url ?? method.image_url;
  const circle: React.CSSProperties = {
    width: 32, height: 32, borderRadius: '50%', flexShrink: 0, boxSizing: 'border-box',
    border: '1px solid var(--gd-card-border, #e5e7eb)', background: '#ffffff', color: '#374151',
  };
  return src
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={src} alt="" style={{ ...circle, objectFit: 'cover', display: 'block' }} />
    : <span aria-hidden style={{ ...circle, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 600 }}>{label.charAt(0).toUpperCase()}</span>;
}

/**
 * The methods with their thumbnails, which a native select cannot draw. The list opens
 * in the flow of the dialog, so its scrolling body never clips it.
 */
function MethodDropdown({ label, placeholder, options, value, onChange, disabled, optionLabel, unavailableText }: {
  label: string;
  placeholder: string;
  options: EventPaymentMethodOption[];
  value: string;
  onChange: (code: string) => void;
  disabled: boolean;
  optionLabel: (o: EventPaymentMethodOption) => string;
  unavailableText: (o: EventPaymentMethodOption) => string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.code === value) ?? null;

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [open]);

  function close() { setOpen(false); trigger.current?.focus(); }

  function onListKey(e: React.KeyboardEvent) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  }

  const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', font: 'inherit', color: 'inherit' };
  return (
    <div>
      <div style={cardSectionLabelStyle}>{label}</div>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={current ? `${label}: ${optionLabel(current)}` : label}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        style={{ ...formControlStyle, ...row, minHeight: 46, cursor: 'pointer' }}
      >
        {current && <MethodThumbnail method={current} label={optionLabel(current)} />}
        <span style={{ flex: 1 }}>{current ? optionLabel(current) : placeholder}</span>
        <span aria-hidden>{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div
          ref={list}
          role="listbox"
          aria-label={label}
          onKeyDown={onListKey}
          style={{ marginTop: 4, border: '1px solid var(--gd-input-border, #d1d5db)', borderRadius: 6, overflow: 'hidden' }}
        >
          {options.map((o) => (
            <button
              key={o.code}
              type="button"
              role="option"
              aria-selected={o.code === value}
              disabled={!o.available}
              onClick={() => { onChange(o.code); close(); }}
              style={{
                ...row, padding: '8px 10px', border: 'none', cursor: o.available ? 'pointer' : 'not-allowed',
                background: o.code === value ? 'var(--gd-card-border, #e5e7eb)' : 'transparent', opacity: o.available ? 1 : 0.55,
              }}
            >
              <MethodThumbnail method={o} label={optionLabel(o)} />
              <span>{optionLabel(o)}{o.available ? '' : ` — ${unavailableText(o)}`}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
