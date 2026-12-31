'use client';

/**
 * #4542 stage 2 — staff add Members to a Calendar Event that offers Professional
 * Services the way the Members App does: the service first, then the Members.
 *
 *   • **Family Only**: search one member, the whole family is listed with a
 *     switch each, and **Accept** saves the switched-on members.
 *   • **Open** (every other service, an individual one included): **Add Member**
 *     builds a selection; a member without an available unit of the service is
 *     explained in an informational modal and not added; **Save** saves it.
 *
 * Nothing is written before Save/Accept, and the one write is stage 1's
 * `POST /bookings/batch` — so notifications and balance changes happen only on
 * a successful save. A `409 capacity_exceeded` opens the capacity modal (one
 * bullet per exceeded limit: clickable thumbnail, name, `current/capacity`);
 * **Save** resends with `confirm_over_capacity`, **Continue editing** returns
 * to the editor with the selection intact.
 *
 * #4877: **+ Add trial guest**, right below the member search, swaps the search for
 * the fields of a person who is not a Member; Save/Accept then books that guest
 * (`POST /bookings/trial-guests`), which is never saved past a capacity. Once the
 * event has bookings their service is fixed: it is named, not asked for again.
 */

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { primaryActionColors, secondaryActionColors } from '@/components/ui';
import {
  formControlStyle, formFieldLabelStyle, formHelpTextStyle, mutedTextColor, separatorColor, themedCheckboxStyle,
} from '@/components/formChrome';
import { MemberSearchInput, type MemberResult } from './MemberSearchInput';
import { EMPTY_TRIAL_GUEST, TrialGuestFields, type TrialGuestDraft } from './TrialGuestFields';
import {
  classifyParticipantSaveRefusal, familyCandidates, holdsAvailableUnit, limitCountLabel, limitImages,
  orderedFamilySelection, participantFlowFor, participantSaveBody,
  type ExceededLimit, type FamilyCandidate, type OfferedService,
} from '@/lib/participantSave';

interface Props {
  sessionId: number;
  services: OfferedService[];
  /** #4877: the service the event's bookings already use (`serviceInUse()`); `null` asks for one. */
  fixedService: OfferedService | null;
  /** Members already holding a place or a queue place on the event. */
  bookedMemberIds: number[];
  /** #4877: the event is still ahead, so a Trial Guest may be added. */
  allowGuest: boolean;
  onSaved: () => void;
  onCancel: () => void;
}

const btn: React.CSSProperties = {
  padding: '7px 14px', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
  border: '1px solid transparent',
};

const thumbBox: React.CSSProperties = {
  width: 36, height: 36, borderRadius: 6, objectFit: 'cover', flexShrink: 0, display: 'block',
  background: separatorColor,
};

function LimitThumbnail({ limit }: { limit: ExceededLimit }) {
  const { thumb, full } = limitImages(limit);
  if (!thumb) {
    return <span aria-hidden style={{ ...thumbBox, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, color: mutedTextColor }}>{limit.name.slice(0, 1).toUpperCase()}</span>;
  }
  return (
    <a href={full ?? thumb} target="_blank" rel="noopener noreferrer" title={limit.name} style={{ flexShrink: 0 }}>
      <img src={thumb} alt={limit.name} style={thumbBox} />
    </a>
  );
}

export function ServiceParticipantsEditor({ sessionId, services, fixedService, bookedMemberIds, allowGuest, onSaved, onCancel }: Props) {
  const t = useTranslations('calendar');
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const [serviceId, setServiceId] = useState<number | null>(services.length === 1 ? services[0].id : null);
  const service = fixedService ?? services.find((s) => s.id === serviceId) ?? null;
  const flow = service ? participantFlowFor(service.booking_type) : null;

  // Family Only
  const [searched, setSearched] = useState<MemberResult | null>(null);
  const [candidates, setCandidates] = useState<FamilyCandidate[]>([]);
  const [switchedOn, setSwitchedOn] = useState<Set<number>>(new Set());
  const [loadingFamily, setLoadingFamily] = useState(false);

  // Open
  const [selection, setSelection] = useState<MemberResult[]>([]);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);

  // Trial Guest (#4877); null while members are being added.
  const [guest, setGuest] = useState<TrialGuestDraft | null>(null);

  // Save
  const [saving, setSaving] = useState(false);
  const [limits, setLimits] = useState<ExceededLimit[] | null>(null);

  const booked = useMemo(() => new Set(bookedMemberIds), [bookedMemberIds]);

  function resetSelection() {
    setSearched(null); setCandidates([]); setSwitchedOn(new Set());
    setSelection([]); setLimits(null); setGuest(null);
  }

  function chooseService(raw: string) {
    const id = raw ? Number(raw) : null;
    setServiceId(id);
    resetSelection();
  }

  async function pickFamilyMember(m: MemberResult) {
    setLoadingFamily(true);
    try {
      let family: any = null;
      try {
        family = (await apiFetch<{ family: any }>(`/members/${m.id}/family`)).family;
      } catch {
        toast(t('ps_load_family_error'));
      }
      const list = familyCandidates(m, family, booked);
      setSearched(m);
      setCandidates(list);
      setSwitchedOn(new Set(list.some((c) => c.member_id === m.id && !c.already_booked) ? [m.id] : []));
    } finally {
      setLoadingFamily(false);
    }
  }

  function toggle(memberId: number) {
    setSwitchedOn((prev) => {
      const next = new Set(prev);
      if (next.has(memberId)) next.delete(memberId); else next.add(memberId);
      return next;
    });
  }

  async function addOpenMember(m: MemberResult) {
    if (!service) return;
    if (booked.has(m.id)) { setNotice({ title: t('ps_not_added_title'), message: t('ps_already_on_event', { name: m.name }) }); return; }
    if (selection.some((s) => s.id === m.id)) { setNotice({ title: t('ps_not_added_title'), message: t('ps_already_selected', { name: m.name }) }); return; }
    setChecking(true);
    try {
      let holds: boolean;
      try {
        const wallet = await apiFetch<{ professional_service_id: number; available_items: number }[]>(`/members/${m.id}/professional-services/wallet`);
        holds = holdsAvailableUnit(wallet, service.id);
      } catch {
        // The wallet could not be read (e.g. its feature is off): the Save still
        // refuses a member without a unit, so the selection is not blocked here.
        holds = true;
      }
      if (!holds) {
        setNotice({ title: t('ps_no_service_title'), message: t('ps_no_service_message', { name: m.name, service: service.name }) });
        return;
      }
      setSelection((prev) => [...prev, m]);
    } finally {
      setChecking(false);
    }
  }

  const memberIds: number[] = flow === 'family' && searched
    ? orderedFamilySelection(switchedOn, searched.id, candidates)
    : selection.map((s) => s.id);

  async function save(confirmOverCapacity: boolean) {
    if (!service || memberIds.length === 0) return;
    setSaving(true);
    try {
      await apiFetch('/bookings/batch', {
        method: 'POST',
        body: JSON.stringify(participantSaveBody({ sessionId, serviceId: service.id, memberIds, confirmOverCapacity })),
      });
      setLimits(null);
      toast(t('ps_saved'), 'success');
      onSaved();
    } catch (err: any) {
      const refusal = classifyParticipantSaveRefusal(err);
      if (refusal.kind === 'capacity') {
        setLimits(refusal.limits);
      } else {
        setLimits(null);
        const name = refusal.kind === 'member' ? refusal.memberName : null;
        setNotice({
          title: t('ps_refused_title'),
          message: name ? `${name}: ${refusal.message ?? t('ps_save_error')}` : (refusal.message ?? t('ps_save_error')),
        });
      }
    } finally {
      setSaving(false);
    }
  }

  async function saveGuest() {
    if (!service || !guest) return;
    setSaving(true);
    try {
      await apiFetch('/bookings/trial-guests', {
        method: 'POST',
        body: JSON.stringify({ class_session_id: sessionId, professional_service_id: service.id, ...guest }),
      });
      toast(t('guest_saved'), 'success');
      onSaved();
    } catch (err: any) {
      const code = err?.body?.code;
      setNotice({
        title: t('ps_refused_title'),
        message: code === 'service_full' || code === 'session_full' ? t('guest_no_places') : (err?.message ?? t('guest_save_error')),
      });
    } finally {
      setSaving(false);
    }
  }

  const canSave = !saving && (guest ? guest.guest_name.trim() !== '' : memberIds.length > 0);
  const addGuestButton = allowGuest && !guest && (
    <button
      type="button" onClick={() => setGuest(EMPTY_TRIAL_GUEST)} disabled={saving} data-testid="add-trial-guest"
      style={{ ...btn, ...secondaryActionColors, alignSelf: 'flex-start' }}
    >
      {t('guest_add')}
    </button>
  );

  const kindLabel = (k: ExceededLimit['kind']) => (k === 'service' ? t('ps_kind_service') : k === 'space' ? t('ps_kind_space') : t('ps_kind_event'));

  return (
    <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {fixedService ? (
        <div data-testid="ps-fixed-service">
          <div style={formFieldLabelStyle}>{t('ps_select_service_label')}</div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{fixedService.name}</div>
          <p style={formHelpTextStyle}>{t('ps_service_fixed')}</p>
        </div>
      ) : (
      <div>
        <label style={formFieldLabelStyle} htmlFor={`ps-service-${sessionId}`}>{t('ps_select_service_label')}</label>
        <select
          id={`ps-service-${sessionId}`} style={formControlStyle}
          value={serviceId ?? ''} onChange={(e) => chooseService(e.target.value)} disabled={saving}
        >
          <option value="">{t('ps_select_service_placeholder')}</option>
          {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {!service && <p style={formHelpTextStyle}>{t('ps_select_service_first')}</p>}
      </div>
      )}

      {service && guest && <TrialGuestFields draft={guest} onChange={setGuest} disabled={saving} />}

      {service && !guest && flow === 'family' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {!searched ? (
            <>
              <MemberSearchInput placeholder={t('ps_family_search')} onSelect={pickFamilyMember} disabled={loadingFamily || saving} />
              {addGuestButton}
              <p style={formHelpTextStyle}>{t('ps_family_hint')}</p>
            </>
          ) : (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {candidates.map((c) => (
                  <label
                    key={c.member_id}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, opacity: c.already_booked ? 0.6 : 1, cursor: c.already_booked ? 'default' : 'pointer' }}
                  >
                    <input
                      type="checkbox" role="switch" style={themedCheckboxStyle}
                      checked={!c.already_booked && switchedOn.has(c.member_id)}
                      disabled={c.already_booked || saving}
                      onChange={() => toggle(c.member_id)}
                    />
                    <span style={{ flex: 1 }}>{c.name}</span>
                    {c.already_booked && <span style={{ fontSize: 11, color: mutedTextColor }}>{t('ps_already_booked')}</span>}
                  </label>
                ))}
              </div>
              <div style={{ fontSize: 12, color: mutedTextColor }}>{t('ps_selected_count', { count: memberIds.length })}</div>
              <button
                type="button" onClick={() => resetSelection()} disabled={saving}
                style={{ ...btn, ...secondaryActionColors, alignSelf: 'flex-start', padding: '4px 10px', fontSize: 12 }}
              >
                {t('ps_change_member')}
              </button>
            </>
          )}
        </div>
      )}

      {service && !guest && flow === 'open' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {selection.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {selection.map((m) => (
                <div key={m.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13 }}>
                  <span>{m.name}</span>
                  <button
                    type="button" disabled={saving}
                    onClick={() => setSelection((prev) => prev.filter((x) => x.id !== m.id))}
                    style={{ ...btn, ...secondaryActionColors, padding: '2px 8px', fontSize: 12 }}
                  >
                    {t('ps_remove')}
                  </button>
                </div>
              ))}
            </div>
          )}
          <div style={formFieldLabelStyle}>{t('ps_add_member')}</div>
          <MemberSearchInput onSelect={addOpenMember} disabled={checking || saving} />
          {/* One Save books members or a guest, so a selection already made is saved first. */}
          {selection.length === 0 && addGuestButton}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        {service && (
          <button
            type="button" onClick={() => (guest ? saveGuest() : save(false))}
            disabled={!canSave}
            style={{ ...btn, ...primaryActionColors, flex: 1, opacity: canSave ? 1 : 0.6 }}
          >
            {saving ? t('ps_saving') : flow === 'family' ? t('ps_accept') : t('ps_save')}
          </button>
        )}
        <button type="button" onClick={guest ? () => setGuest(null) : onCancel} disabled={saving} style={{ ...btn, ...secondaryActionColors }}>
          {t('ps_cancel')}
        </button>
      </div>

      <ConfirmDialog
        open={limits !== null}
        tone="primary"
        title={t('ps_capacity_title')}
        message={t('ps_capacity_message')}
        details={(
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {(limits ?? []).map((l) => (
              <li key={`${l.kind}-${l.id}`} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                <span aria-hidden>•</span>
                <LimitThumbnail limit={l} />
                <span style={{ flex: 1 }}>
                  <span style={{ display: 'block', fontWeight: 600 }}>{l.name}</span>
                  <span style={{ display: 'block', fontSize: 12, color: mutedTextColor }}>
                    {kindLabel(l.kind)}{l.reason === 'below_minimum' && l.minimum != null ? ` · ${t('ps_capacity_minimum', { min: l.minimum })}` : ''}
                  </span>
                </span>
                <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{limitCountLabel(l)}</strong>
              </li>
            ))}
          </ul>
        )}
        confirmLabel={t('ps_save')}
        cancelLabel={t('ps_continue_editing')}
        onConfirm={() => save(true)}
        onCancel={() => setLimits(null)}
        busy={saving}
      />

      <ConfirmDialog
        open={notice !== null}
        tone="primary"
        title={notice?.title}
        message={notice?.message ?? ''}
        cancelLabel={t('ps_ok')}
        onCancel={() => setNotice(null)}
      />
    </div>
  );
}
