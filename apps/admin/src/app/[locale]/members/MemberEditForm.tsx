'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { primaryBtnStyle } from '@/components/ui';
import {
  cardSectionLabelStyle,
  formActionsRowStyle,
  formControlStyle,
  formErrorStyle,
  formFieldErrorStyle,
  formHelpTextStyle,
  formValueStyle,
  innerCardStyle,
  secondaryBtnStyle,
} from '@/components/formChrome';
import type { CenterOption } from '@/context/CenterContext';
import { validateDocumentId } from '@/lib/documentId';
import { isMemberFieldRequired, requiredLabel } from '@/lib/memberRequiredFields';
import {
  MEMBER_GENDER_OPTIONS,
  memberGenderLabelKey,
  newMemberAnnounceKey,
  newMemberValueKey,
  type MemberEditableFieldSpec,
  type MemberEditFormValues,
} from './memberProfile';
import { MemberProfileLayout, NewMemberValue, newMemberChipStyle, profileInlineFieldLabelStyle } from './MemberProfileLayout';
import { MemberImageField } from '@/components/MemberImageField';
import { defaultCenterRequired } from './memberLocation';
import { defaultPaymentMethodLabel, type DefaultPaymentMethodOption } from './defaultPaymentMethod';

// #797: the field set itself lives in memberProfile.ts, shared with the
// read-only PROFILE section of the expanded row so the two cannot drift apart.
// #882: so does the layout — this form renders MemberProfileLayout, and what it
// adds is the control inside each cell plus the Save/Cancel pair.
// #929: and the chrome is the app's (`components/formChrome.ts`) — the section
// header, the card the fields sit in, the control box, the help and error lines
// and the secondary button are the same objects the read-only card uses, so the
// two modes are one card with the values swapped for inputs. Save is a primary
// action and takes the Theme's primary-button colours (#912), not `btnStyle()`'s
// `--brand`, which is the sidebar's selected-item colour.
export type { MemberEditFormValues };

export function MemberEditForm({
  form, isNewMember, welcomed, error, saving,
  image, email = null,
  showCenters, onlineMember = false, centerOptions, defaultCenterId,
  onChange, onDefaultCenterChange,
  paymentMethod = null,
  onSave, onCancel,
}: {
  form: MemberEditFormValues;
  /** #3980 — the Member's saved email, shown read-only after the name (never submitted). */
  email?: string | null;
  /**
   * #1374 — the Member's profile image. Not form state: the control uploads
   * and removes through the Member's own image routes the moment staff act,
   * and hands the page the row that came back, so Save neither carries nor can
   * undo it (the key needs the id, which an existing Member has).
   */
  image: {
    memberId: number;
    imageUrl: string | null;
    stamp: string | null | undefined;
    onChanged: (member: unknown) => void;
    retry: { file: Blob; error: string } | null;
    onRetryConsumed: () => void;
  };
  /**
   * #927 §4/§5 — the Member's calculated `New Member` status, shown here
   * exactly as the read-only Profile shows it. It is not form state: there is
   * no value to change, so it is never submitted and the `PUT` is untouched.
   */
  isNewMember: boolean;
  /**
   * #1367 — the "Welcomed" checkbox. Not form state: it persists the moment it
   * is ticked, through `PUT /members/:id/welcomed`, so Save neither carries nor
   * can undo it.
   */
  welcomed: { checked: boolean; busy: boolean; error: string | null; onChange: (next: boolean) => void };
  error: string | null;
  saving: boolean;
  showCenters: boolean;
  /** #3832: an Online Member has no Default Center; the slot reads Online and offers no control. */
  onlineMember?: boolean;
  /** #2381: the centers the Member's Membership Plans cover. */
  centerOptions: CenterOption[];
  defaultCenterId: number | null;
  onChange: (form: MemberEditFormValues) => void;
  onDefaultCenterChange: (id: number | null) => void;
  /**
   * #3497 — the Default Payment Method selector, below Default Center. The
   * options are the server's (Automated always among them, whether or not the
   * member has a stored token); Save asks the page to confirm a change.
   */
  paymentMethod?: {
    value: string;
    options: DefaultPaymentMethodOption[];
    onChange: (code: string) => void;
  } | null;
  onSave: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations('members');
  const tCommon = useTranslations('common');
  const welcomedInputId = React.useId();
  const showDocError = documentIdShowsError(form.nif_nie_passport);

  const renderField = (field: MemberEditableFieldSpec) => (
    <MemberProfileFieldControl field={field} form={form} onChange={onChange} />
  );

  return (
    <div style={panel}>
      <div style={cardSectionLabelStyle}>{t('section_profile')}</div>

      {/* The same card the read-only PROFILE section renders in, so switching
          modes swaps the controls and moves nothing else (#929 §3). */}
      <div style={innerCardStyle}>
        <MemberProfileLayout
          email={email ? { label: t('label_email_readonly'), value: email } : null}
          image={{
            label: t('label_image'),
            content: (
              <MemberImageField
                target={{ kind: 'immediate', ...image }}
                disabled={saving}
                label={(key) => t(key)}
              />
            ),
          }}
          fieldLabel={(field) => requiredLabel(t(field.editLabelKey), isMemberFieldRequired(field.key))}
          renderField={renderField}
          renderCalculated={() => (
            <>
              <NewMemberValue
                isNewMember={isNewMember}
                label={t(newMemberValueKey(isNewMember))}
                announce={t(newMemberAnnounceKey(isNewMember))}
              />
              {/* #3462 — the label in the grid's label column, the checkbox chip in the value
                  column, so Welcomed lines up with New Member exactly as in the read-only half. */}
              <label htmlFor={welcomedInputId} style={profileInlineFieldLabelStyle}>{t('label_welcomed')}</label>
              <label style={{ ...newMemberChipStyle(welcomed.checked), display: 'inline-flex', alignItems: 'center', gap: 6, justifySelf: 'start' }}>
                <input
                  id={welcomedInputId}
                  type="checkbox"
                  checked={welcomed.checked}
                  disabled={welcomed.busy || saving}
                  onChange={(e) => welcomed.onChange(e.target.checked)}
                />
                {welcomed.checked ? t('welcomed_yes') : t('welcomed_no')}
              </label>
            </>
          )}
          centers={
            onlineMember
              ? { defaultLabel: t('default_center'), default: <p style={formValueStyle}>{tCommon('location_online')}</p> }
              : showCenters
              ? {
                  defaultLabel: requiredLabel(t('default_center'), defaultCenterRequired('physical', showCenters)),
                  default: (
                    <select
                      style={formControlStyle}
                      value={defaultCenterId ?? ''}
                      onChange={(e) => onDefaultCenterChange(e.target.value ? Number(e.target.value) : null)}
                    >
                      <option value="">{t('default_center_none')}</option>
                      {centerOptions.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  ),
                }
              : null
          }
          paymentMethod={
            paymentMethod
              ? {
                  label: t('default_payment_method'),
                  content: (
                    <select
                      style={formControlStyle}
                      value={paymentMethod.value}
                      onChange={(e) => paymentMethod.onChange(e.target.value)}
                      aria-label={t('default_payment_method')}
                    >
                      {paymentMethod.options.map((o) => (
                        <option key={o.code} value={o.code}>
                          {defaultPaymentMethodLabel(o.code, paymentMethod.options, t('default_payment_method_automated'))}
                        </option>
                      ))}
                    </select>
                  ),
                }
              : null
          }
        />

        {welcomed.error && <p style={formErrorStyle}>{welcomed.error}</p>}

        {error && <p style={formErrorStyle}>{error}</p>}

        <div style={formActionsRowStyle}>
          <button onClick={onCancel} style={secondaryBtnStyle} disabled={saving}>{t('cancel')}</button>
          <button onClick={onSave} style={primaryBtnStyle()} disabled={saving || showDocError}>
            {saving ? t('saving') : t('save_changes')}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The expanded body's own inset — the read-only half's `panel`, with no bottom
 * padding: the first section below supplies its own, so the two panels do not
 * stack two insets into one gap.
 */
const panel: React.CSSProperties = { padding: '16px 24px 0' };

/** The Assigned Centers checkbox list: scrolls rather than growing the card. */
const centerListStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  maxHeight: 140,
  overflowY: 'auto',
  border: '1px solid var(--gd-input-border, #d1d5db)',
  borderRadius: 6,
  padding: 10,
  background: 'var(--gd-input-bg, #ffffff)',
};

/** #4026 — a document number typed but invalid; empty is allowed. */
export function documentIdShowsError(value: string): boolean {
  return value !== '' && !validateDocumentId(value).valid;
}

/**
 * The control one editable Profile field is filled in with. #4026: shared by
 * the Edit form and the Add Member form, so creating a Member offers exactly
 * the inputs editing one does.
 */
export function MemberProfileFieldControl({
  field, form, onChange,
}: {
  field: MemberEditableFieldSpec;
  form: MemberEditFormValues;
  onChange: (form: MemberEditFormValues) => void;
}) {
  const t = useTranslations('members');
  const placeholder = field.placeholderKey ? t(field.placeholderKey) : undefined;
  const value = form[field.key];
  const update = (next: string) => onChange({ ...form, [field.key]: next });

  if (field.kind === 'multiline') {
    return (
      <textarea
        style={{ ...formControlStyle, height: 70, resize: 'vertical' }}
        value={value}
        onChange={(e) => update(e.target.value)}
        placeholder={placeholder}
      />
    );
  }

  if (field.kind === 'gender') {
    const legacy = value && !(MEMBER_GENDER_OPTIONS as readonly string[]).includes(value) ? value : null;
    return (
      <select style={formControlStyle} value={value} onChange={(e) => update(e.target.value)}>
        <option value="">—</option>
        {MEMBER_GENDER_OPTIONS.map((g) => (
          <option key={g} value={g}>{t(memberGenderLabelKey(g)!)}</option>
        ))}
        {legacy && <option value={legacy}>{legacy}</option>}
      </select>
    );
  }

  return (
    <>
      <input
        type={field.kind === 'date' ? 'date' : undefined}
        style={formControlStyle}
        value={value}
        onChange={(e) => update(e.target.value)}
        placeholder={placeholder}
        autoFocus={field.key === 'first_name'}
      />
      {field.key === 'nif_nie_passport' && documentIdShowsError(value) ? (
        <p style={formFieldErrorStyle}>{t('error_document_invalid')}</p>
      ) : field.helpKey ? (
        <p style={formHelpTextStyle}>{t(field.helpKey)}</p>
      ) : null}
    </>
  );
}
