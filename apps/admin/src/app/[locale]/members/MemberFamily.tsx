'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { formatGymAmount, formatGymDate } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { primaryBtnSmall } from '@/components/ui';
import {
  cardMutedTextStyle, formControlStyle, formErrorStyle, secondaryBtnSmall,
} from '@/components/formChrome';
import { DataTable, type Column } from '@/components/DataTable';
import { listMutedCellTextStyle, listNameBadgeAccentStyle } from '@/components/listChrome';
import { MemberAvatar } from '@/components/MemberAvatar';
import { YesNoToggle } from '@/components/YesNoToggle';
import { memberImagePreviewSrc } from '@/components/MemberImageField';
import { SAFE_IMAGE_SRC } from '@/lib/exerciseImageUpload';
import { overlayStyle, modalStyle } from '@/components/ui';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import {
  blockingFromRefusal, joinStep, movingFromJoinRefusal, removalPlanHref, removalStep,
  type JoinPreview, type PendingPayments, type RemovalItems, type RemovalPreview, type RemovalStep,
} from '@/lib/familyMemberRemoval';

interface FamilyMember { member_id: number; name: string; email: string; is_owner: boolean; is_viewer?: boolean;
  image_url?: string | null; image_thumbnail_url?: string | null; modified_at?: string | null;
  /** #4645: when they joined this family (UTC instant), read-only. */
  joined_at?: string | null }
interface Family { id: number; name: string; owner_member_id: number | null; members: FamilyMember[] }
interface Candidate { id: number; name: string }

// #4483 stage 3: a Remove opens the dialog its preview decides — blocked, confirm-what-moves or plain.
// #4485: an Add member whose preview lists anything opens the join's blocked or confirm-the-transfer dialog.
type JoiningMember = { member_id: number; name: string; image_url?: string | null;
  image_thumbnail_url?: string | null; modified_at?: string | null };
// #4645 stage 4: each dialog also carries the payments that stay with whoever owes them (null when the
// preview failed or did not say), drawn by `PendingPaymentsList`.
type Pending =
  | { kind: 'remove'; member: FamilyMember; step: RemovalStep; payments: PendingPayments | null }
  | { kind: 'join'; member: JoiningMember; step: RemovalStep; payments: PendingPayments | null }
  | null;

/**
 * #4645 stage 4 (§7) — the payments that stay with `payments.payer_name` through the change, each
 * with its name and amount, and their total. Informative only: `note` says who keeps them; the
 * amounts are the API's, formatted with the gym's settings.
 */
function PendingPaymentsList({ payments, note }: { payments: PendingPayments; note: string }) {
  const t = useTranslations();
  const gymFormat = useGymFormatSettings();
  const amount = (v: string) => formatGymAmount(Number(v), gymFormat);
  return (
    <div style={{ marginTop: 12 }} data-testid="family-pending-payments">
      <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('members.family_pending_title')}</div>
      {payments.items.length === 0 ? (
        <p style={{ ...cardMutedTextStyle, margin: 0 }}>{t('members.family_pending_none', { name: payments.payer_name })}</p>
      ) : (
        <>
          <p style={{ margin: '0 0 6px' }}>{note}</p>
          <ul style={{ listStyle: 'none', margin: 0, padding: '0 0 0 12px', display: 'flex', flexDirection: 'column', gap: 4, maxHeight: '30vh', overflowY: 'auto' }}>
            {payments.items.map((p) => (
              <li key={p.billing_event_id} style={{ display: 'flex', gap: 12, justifyContent: 'space-between' }}>
                <span>{p.name || t('members.family_pending_unnamed')}</span>
                <span style={{ whiteSpace: 'nowrap' }}>{amount(p.amount)}</span>
              </li>
            ))}
          </ul>
          <div style={{ display: 'flex', gap: 12, justifyContent: 'space-between', fontWeight: 600, marginTop: 6, paddingLeft: 12 }}>
            <span>{t('members.family_pending_total')}</span>
            <span style={{ whiteSpace: 'nowrap' }}>{amount(payments.total)}</span>
          </div>
        </>
      )}
    </div>
  );
}

/** A recurring Product's detail as the removal dialog's modal draws it (#4559). */
interface ProductDetailTarget { name: string; imageUrl: string | null; description: string | null }

/**
 * The plans and Products a removal dialog lists, each with its thumbnail. A plan's name links to
 * its place; a recurring Product's name is plain text and its image opens the Product's detail
 * modal (#4559), read from the Products catalogue it was sold from.
 */
function RemovalItemList({ items, locale, plansLabel, productsLabel }: {
  items: RemovalItems; locale: string; plansLabel: string; productsLabel: string;
}) {
  const t = useTranslations('assigned_plans_page');
  const { apiFetch } = useApiClient();
  const [detail, setDetail] = useState<ProductDetailTarget | null>(null);
  const closeDetail = useCallback(() => setDetail(null), []);
  const thumbStyle: React.CSSProperties = { width: 32, height: 32, objectFit: 'cover', borderRadius: 6, flexShrink: 0, display: 'block' };
  const thumbnail = (thumb: string | null) => (thumb && SAFE_IMAGE_SRC.test(thumb) ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={thumb} alt="" width={32} height={32} style={thumbStyle} />
  ) : (
    <span aria-hidden="true" style={{ ...thumbStyle, background: 'var(--gd-app-bg, #e5e7eb)' }} />
  ));
  const openProduct = (l: RemovalItems['products'][number]) => {
    // The modal opens at once with what the dialog already holds; the catalogue's full image and
    // description replace it when they arrive. A Product the catalogue no longer has keeps the thumbnail.
    setDetail({ name: l.name, imageUrl: l.image_thumbnail_url, description: null });
    if (l.product_id == null) return;
    apiFetch<{ display_name?: string | null; name?: string | null; image_url?: string | null;
      display_description?: string | null; description?: string | null }>(`/products/${l.product_id}`)
      .then((p) => setDetail((d) => (d && d.name === l.name ? {
        name: l.name,
        imageUrl: p.image_url ?? l.image_thumbnail_url,
        description: p.display_description ?? p.description ?? null,
      } : d)))
      .catch(() => { /* keep the thumbnail-only detail */ });
  };
  const listStyle: React.CSSProperties = { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 };
  // #4559: more room under each heading and the entries set in slightly from it.
  const groupListStyle: React.CSSProperties = { ...listStyle, paddingLeft: 12 };
  const headingStyle: React.CSSProperties = { fontWeight: 600, marginBottom: 10 };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 8, maxHeight: '50vh', overflowY: 'auto' }}>
      {items.plans.length > 0 && (
        <div>
          <div style={headingStyle}>{plansLabel}</div>
          <ul style={groupListStyle}>
            {items.plans.map((p) => (
              <li key={`p${p.anchor_plan_snapshot_id}`}>
                <a href={removalPlanHref(p, locale)} style={{ display: 'flex', alignItems: 'center', gap: 8, textDecoration: 'none', color: 'inherit' }}>
                  {thumbnail(p.image_thumbnail_url)}
                  <span style={{ textDecoration: 'underline' }}>{p.name}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {items.products.length > 0 && (
        <div>
          <div style={headingStyle}>{productsLabel}</div>
          <ul style={groupListStyle}>
            {items.products.map((l) => (
              <li key={`l${l.line_id}`} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button type="button" aria-label={l.name} onClick={() => openProduct(l)}
                  style={{ padding: 0, border: 'none', background: 'none', cursor: 'pointer', flexShrink: 0, borderRadius: 6 }}>
                  {thumbnail(l.image_thumbnail_url)}
                </button>
                <span>{l.name}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <ProfessionalServiceImageModal
        target={detail}
        onClose={closeDetail}
        closeLabel={t('close')}
        noImageLabel={t('detail_no_image')}
        noDescriptionLabel={t('detail_no_description')}
      />
    </div>
  );
}

/** The name cell spaces its own parts, so the pill drops its margin. */
const badgeStyle: React.CSSProperties = { ...listNameBadgeAccentStyle, marginLeft: 0 };

/**
 * #2123 stage 1 — the Member card's **Family** tab. The family is the server's
 * (`/members/:id/family`): this component only draws it and calls the routes, and decides
 * no ownership rule. The owner is shown as the future payer of family purchases.
 */
export function MemberFamily({ memberId, canWrite }: { memberId: number | string; canWrite: boolean }) {
  const t = useTranslations();
  const gymFormat = useGymFormatSettings();
  const locale = useLocale();
  const { apiFetch } = useApiClient();
  const base = `/members/${memberId}/family`;
  const [family, setFamily] = useState<Family | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [photo, setPhoto] = useState<FamilyMember | null>(null);

  const load = useCallback(() => {
    apiFetch<{ family: Family | null }>(base)
      .then((r) => { setFamily(r.family); setFailed(false); })
      .catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) { setCandidates([]); return; }
    const handle = setTimeout(() => {
      apiFetch<Candidate[]>(`/members?q=${encodeURIComponent(q)}`)
        .then((rows) => setCandidates(rows.filter((m) => !family?.members.some((f) => f.member_id === m.id))))
        .catch(() => setCandidates([]));
    }, 250);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, family]);

  async function run(fn: () => Promise<{ family: Family | null } | undefined | void>) {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r && 'family' in r) setFamily(r.family); else setFamily(null);
      setSearch('');
    } catch (err: any) {
      setError(err?.body?.error ?? t('members.family_action_error'));
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  // #4483 stage 3: the preview decides which dialog Remove opens. A failed preview falls back to
  // the plain question; the server still refuses a blocked removal and the dialog then shows why.
  async function askRemove(m: FamilyMember) {
    setBusy(true);
    setError(null);
    let preview: RemovalPreview | null = null;
    try {
      preview = (await apiFetch<{ removal: RemovalPreview }>(`${base}/members/${m.member_id}/removal`)).removal;
    } catch { preview = null; }
    setBusy(false);
    setPending({ kind: 'remove', member: m, step: removalStep(preview),
      // The owner is never removed while others remain (the server says why); nothing of theirs to list.
      payments: m.is_owner ? null : preview?.pending_payments ?? null });
  }

  async function confirmRemove(m: FamilyMember) {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`${base}/members/${m.member_id}`, { method: 'DELETE' });
      // Re-read: the member on screen may be the one who left (they now own a family of their own).
      const r = await apiFetch<{ family: Family | null }>(base);
      setFamily(r.family);
      setPending(null);
    } catch (err: any) {
      const blocking = blockingFromRefusal(err);
      if (blocking) setPending({ kind: 'remove', member: m, step: { kind: 'blocked', items: blocking }, payments: null });
      else { setError(err?.body?.error ?? t('members.family_action_error')); setPending(null); }
    } finally {
      setBusy(false);
    }
  }

  // #4485: the preview decides whether Add member asks first. Nothing to hand over adds straight
  // away, as before; a failed preview also adds straight away, and the server's 409 then opens the dialog.
  async function askJoin(c: Candidate) {
    setBusy(true);
    setError(null);
    let preview: JoinPreview | null = null;
    try {
      preview = (await apiFetch<{ join: JoinPreview }>(`${base}/members/joining/${c.id}`)).join;
    } catch { preview = null; }
    setBusy(false);
    const step = joinStep(preview);
    const who: JoiningMember = preview ?? { member_id: c.id, name: c.name };
    if (step.kind === 'confirm') confirmJoin(who, false);
    else setPending({ kind: 'join', member: who, step, payments: preview?.pending_payments ?? null });
  }

  async function confirmJoin(m: JoiningMember, transfer: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ family: Family | null }>(`${base}/members`, {
        method: 'POST', body: JSON.stringify(transfer ? { member_id: m.member_id, confirm_transfer: true } : { member_id: m.member_id }),
      });
      setFamily(r.family);
      setSearch('');
      setPending(null);
    } catch (err: any) {
      const blocking = blockingFromRefusal(err, 'join_blocked');
      const moving = movingFromJoinRefusal(err);
      if (blocking) setPending({ kind: 'join', member: m, step: { kind: 'blocked', items: blocking }, payments: null });
      else if (moving) setPending((p) => ({
        kind: 'join', member: m, step: { kind: 'move', items: moving }, payments: p?.kind === 'join' ? p.payments : null,
      }));
      else { setError(err?.body?.error ?? t('members.family_action_error')); setPending(null); }
    } finally {
      setBusy(false);
    }
  }

  if (failed) return <p style={formErrorStyle}>{t('members.family_error')}</p>;
  if (family === undefined) return <p style={cardMutedTextStyle}>{t('members.family_loading')}</p>;

  if (family === null) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <p style={cardMutedTextStyle}>{t('members.family_none')}</p>
        {canWrite && (
          <div>
            <button style={primaryBtnSmall()} disabled={busy} onClick={() => run(() => apiFetch(base, { method: 'POST', body: JSON.stringify({}) }))}>
              {t('members.family_create')}
            </button>
          </div>
        )}
        {error && <p style={formErrorStyle}>{error}</p>}
      </div>
    );
  }

  const owner = family.members.find((m) => m.is_owner);
  // #2670: every member belongs to a family, so a member alone in theirs cannot be
  // removed from it (the server answers 409 family_required). #4486: a family cannot be dissolved.
  const alone = family.members.length <= 1;
  // #4405: staff give or remove the #4309 Viewer role of a non-owner member; the
  // server (`PUT …/family/members/:id/viewer`) decides who may hold it.
  const hasOthers = family.members.some((m) => !m.is_owner);
  function setViewer(m: FamilyMember, next: boolean) {
    run(() => apiFetch<{ family: Family | null }>(`${base}/members/${m.member_id}/viewer`, {
      method: 'PUT', body: JSON.stringify({ is_viewer: next }),
    }));
  }
  const columns: Column<FamilyMember>[] = [
    {
      key: 'member',
      header: t('members.family_col_member'),
      mobile: 'name',
      title: (m) => m.name,
      render: (m) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {m.image_url && SAFE_IMAGE_SRC.test(memberImagePreviewSrc(m.image_url, m.modified_at) ?? '') ? (
            <button type="button" onClick={() => setPhoto(m)} aria-label={t('members.family_photo_open', { name: m.name })}
              style={{ border: 0, padding: 0, background: 'none', cursor: 'pointer', display: 'flex', borderRadius: '50%', flexShrink: 0 }}>
              <MemberAvatar name={m.name} imageUrl={m.image_thumbnail_url ?? m.image_url} stamp={m.modified_at} />
            </button>
          ) : (
            <MemberAvatar name={m.name} imageUrl={null} />
          )}
          {/* Wraps rather than truncates on a phone: this table is the only place the email is read. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '2px 8px', flexWrap: 'wrap', minWidth: 110, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
            <span style={{ fontWeight: 500 }}>{m.name}</span>
            {m.is_owner && <span style={badgeStyle}>{t('members.family_owner_badge')}</span>}
            {!m.is_owner && m.is_viewer && !canWrite && <span style={badgeStyle}>{t('members.family_viewer')}</span>}
            <span style={listMutedCellTextStyle}>{m.email}</span>
          </div>
        </div>
      ),
    },
    {
      // #4816: when they joined this family, a column of its own beside the name.
      key: 'joined',
      header: t('members.family_col_joined'),
      width: 180,
      mobile: 'keep',
      render: (m) => (
        <span style={{ whiteSpace: 'nowrap' }} data-testid={`family-joined-${m.member_id}`}>
          {m.joined_at ? formatGymDate(m.joined_at, gymFormat) : '—'}
        </span>
      ),
    },
    {
      // Not pinned on a phone (`actions`): the switch and two buttons beside the pinned name would
      // cover the date. They scroll into view after it.
      key: 'actions',
      header: '',
      mobile: 'secondary',
      render: (m) => (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'flex-end', whiteSpace: 'nowrap' }}>
          {canWrite && !m.is_owner && (
            <YesNoToggle
              checked={m.is_viewer === true}
              onChange={(next) => setViewer(m, next)}
              yesLabel={t('members.family_viewer_yes')}
              noLabel={t('members.family_viewer_no')}
              ariaLabel={t('members.family_viewer_toggle', { name: m.name })}
              disabled={busy}
            />
          )}
          <a href={`/${locale}/members?member=${m.member_id}`} style={{ ...secondaryBtnSmall, textDecoration: 'none', display: 'inline-block' }}>
            {t('members.family_view')}
          </a>
          {canWrite && !alone && (
            <button style={secondaryBtnSmall} disabled={busy} onClick={() => askRemove(m)}>
              {t('members.family_remove')}
            </button>
          )}
        </div>
      ),
    },
  ];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ fontWeight: 600 }}>{family.name}</div>
      {owner && <p style={cardMutedTextStyle}>{t('members.family_payer_note', { name: owner.name })}</p>}
      {hasOthers && <p style={cardMutedTextStyle}>{t('members.family_viewer_help')}</p>}
      <DataTable
        columns={columns}
        rows={family.members}
        rowKey={(m) => m.member_id}
        loadingText={t('members.family_loading')}
        emptyText=""
        themedCellText
      />
      {canWrite && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input style={formControlStyle} value={search} placeholder={t('members.family_add_placeholder')}
            aria-label={t('members.family_add_member')} onChange={(e) => setSearch(e.target.value)} />
          {candidates.map((c) => (
            <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>{c.name}</span>
              <button style={primaryBtnSmall()} disabled={busy}
                onClick={() => askJoin(c)}>
                {t('members.family_add_member')}
              </button>
            </div>
          ))}
        </div>
      )}
      {error && <p style={formErrorStyle}>{error}</p>}
      {photo && (
        <div style={overlayStyle} onClick={() => setPhoto(null)} role="presentation"
          onKeyDown={(e) => { if (e.key === 'Escape') setPhoto(null); }}>
          <div role="dialog" aria-modal="true" aria-label={photo.name}
            style={{ ...modalStyle, width: 'auto', maxWidth: '90vw', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}
            onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={memberImagePreviewSrc(photo.image_url, photo.modified_at) ?? ''} alt={photo.name}
              style={{ maxWidth: '100%', maxHeight: '75vh', objectFit: 'contain', display: 'block' }} />
            <div><button type="button" autoFocus style={secondaryBtnSmall} onClick={() => setPhoto(null)}>{t('members.family_photo_close')}</button></div>
          </div>
        </div>
      )}
      {pending?.kind === 'join' ? (
        pending.step.kind === 'blocked' ? (
          <ConfirmDialog
            open
            title={t('members.family_join_blocked_title')}
            message={t('members.family_join_blocked', { name: pending.member.name })}
            details={<RemovalItemList items={pending.step.items} locale={locale}
              plansLabel={t('members.family_remove_plans')} productsLabel={t('members.family_remove_products')} />}
            cancelLabel={t('members.family_remove_close')}
            onCancel={() => setPending(null)}
          />
        ) : (
          <ConfirmDialog
            open
            title={t('members.family_join_title')}
            message={t('members.family_join_transfer', {
              name: pending.member.name, owner: owner?.name ?? t('members.family_owner_badge'),
            })}
            details={(
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                  <MemberAvatar name={pending.member.name}
                    imageUrl={pending.member.image_thumbnail_url ?? pending.member.image_url ?? null}
                    stamp={pending.member.modified_at} />
                  <span style={{ fontWeight: 600 }}>{pending.member.name}</span>
                </div>
                {pending.step.kind === 'move' && (
                  <RemovalItemList items={pending.step.items} locale={locale}
                    plansLabel={t('members.family_remove_plans')} productsLabel={t('members.family_remove_products')} />
                )}
                {pending.payments && (
                  <PendingPaymentsList payments={pending.payments}
                    note={t('members.family_pending_stay_joining', {
                      name: pending.payments.payer_name, owner: owner?.name ?? t('members.family_owner_badge'),
                    })} />
                )}
              </>
            )}
            confirmLabel={t('members.family_confirm_action')}
            cancelLabel={t('members.family_cancel')}
            busy={busy}
            tone="primary"
            onCancel={() => setPending(null)}
            onConfirm={() => confirmJoin(pending.member, true)}
          />
        )
      ) : pending?.step.kind === 'blocked' ? (
        <ConfirmDialog
          open
          title={t('members.family_remove_blocked_title')}
          message={t('members.family_remove_blocked', { name: pending.member.name })}
          details={<RemovalItemList items={pending.step.items} locale={locale}
            plansLabel={t('members.family_remove_plans')} productsLabel={t('members.family_remove_products')} />}
          cancelLabel={t('members.family_remove_close')}
          onCancel={() => setPending(null)}
        />
      ) : (
        <ConfirmDialog
          open={pending !== null}
          message={pending ? t('members.family_confirm_remove', { name: pending.member.name }) : ''}
          details={pending && (pending.step.kind === 'move' || pending.payments) ? (
            <>
              {pending.step.kind === 'move' && (<>
                <p style={{ margin: '8px 0 0' }}>{t('members.family_remove_moving', { name: pending.member.name })}</p>
                <RemovalItemList items={pending.step.items} locale={locale}
                  plansLabel={t('members.family_remove_plans')} productsLabel={t('members.family_remove_products')} />
              </>)}
              {pending.payments && (
                <PendingPaymentsList payments={pending.payments}
                  note={t('members.family_pending_stay_owner', { name: pending.member.name, owner: pending.payments.payer_name })} />
              )}
            </>
          ) : undefined}
          confirmLabel={t('members.family_confirm_action')}
          cancelLabel={t('members.family_cancel')}
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => { if (pending) confirmRemove(pending.member); }}
        />
      )}
    </div>
  );
}
