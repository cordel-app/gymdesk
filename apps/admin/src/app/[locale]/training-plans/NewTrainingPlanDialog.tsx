'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { overlayStyle, modalStyle, primaryBtnStyle } from '@/components/ui';
import { useToast } from '@/components/Toast';
import { SupersedePlanDialog, supersededPlanOf } from '@/components/SupersedePlanDialog';
import { errorTextColor, formFieldErrorStyle, modalActionsRowStyle, inputControlColors, secondaryTextColor, secondaryBtnStyle } from '@/components/formChrome';

/**
 * #67: the New Training Plan dialog shared by the Training Plans page and the
 * templates page's "Assign Plan to Member" shortcut (presetTemplate skips the
 * mode step). POSTs to /training-plans; the plan starts on the gym's today, which
 * the API decides. When the member already has an active plan the API creates the new
 * one as a Draft (#4723) and `SupersedePlanDialog` replaces the form: Accept activates
 * the Draft, Cancel leaves it a Draft and the active plan as it was.
 */

interface TemplateOption { id: number; name: string }
interface MemberOption { id: number; name: string }
export interface CreatedPlan {
  id: number; member_id: number; name: string;
  status?: string; current_plan?: { id: number; name: string } | null; active_count?: number;
}

export function NewTrainingPlanDialog({ open, presetTemplate, presetMember, onClose, onCreated }: {
  open: boolean;
  presetTemplate?: TemplateOption | null;
  /** #1962: launched from a Member's card — the member is fixed, not chosen. */
  presetMember?: MemberOption | null;
  onClose: () => void;
  onCreated: (plan: CreatedPlan) => void;
}) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const [mode, setMode] = useState<'template' | 'scratch' | null>(null);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [memberId, setMemberId] = useState('');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The plan just created as a Draft because the member has an active one: awaiting Accept or Cancel.
  const [draft, setDraft] = useState<CreatedPlan | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode(presetTemplate ? 'template' : null);
    setTemplateId(presetTemplate ? String(presetTemplate.id) : '');
    setMemberId(presetMember ? String(presetMember.id) : '');
    setName(presetTemplate?.name ?? '');
    setNameTouched(false);
    setError(null);
    setDraft(null);
  }, [open, presetTemplate, presetMember?.id]);

  useEffect(() => {
    if (!open || presetMember) return;
    apiFetch<MemberOption[]>('/members').then(setMembers).catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!open || mode !== 'template' || presetTemplate) return;
    apiFetch<{ items: TemplateOption[] }>('/training-plan-templates?status=active&limit=100')
      .then((res) => setTemplates(res.items))
      .catch(() => {});
  }, [open, mode, presetTemplate]);

  if (!open) return null;

  function pickTemplate(value: string) {
    setTemplateId(value);
    if (!nameTouched) {
      const tpl = templates.find((o) => String(o.id) === value);
      setName(tpl?.name ?? '');
    }
  }

  async function save() {
    if (!memberId) { setError(t('training_plans.error_member_required')); return; }
    if (mode === 'template' && !templateId) { setError(t('training_plans.error_template_required')); return; }
    if (mode === 'scratch' && !name.trim()) { setError(t('training_plans.error_name_required')); return; }
    setSaving(true); setError(null);
    try {
      const plan = await apiFetch<CreatedPlan>('/training-plans', {
        method: 'POST',
        body: JSON.stringify({
          member_id: parseInt(memberId, 10),
          template_id: mode === 'template' ? parseInt(templateId, 10) : null,
          name: name.trim() || null,
          draft_if_active: true,
        }),
      });
      if (plan.status === 'draft') setDraft(plan);
      else onCreated(plan);
    } catch (err: any) {
      setError(err.message ?? t('training_plans.error_generic'));
    } finally {
      setSaving(false);
    }
  }

  async function acceptSupersede(plan: CreatedPlan) {
    setSaving(true); setError(null);
    try {
      await apiFetch(`/members/${plan.member_id}/training-plans/${plan.id}/activate`, {
        method: 'POST', body: JSON.stringify({ confirm: true }),
      });
      onCreated(plan);
    } catch (err: any) {
      setError(err.message ?? t('training_plans.error_generic'));
    } finally {
      setSaving(false);
    }
  }

  function keepDraft(plan: CreatedPlan) {
    toast(t('training_plans.kept_as_draft'), 'success');
    onCreated(plan);
  }

  if (draft) {
    return (
      <SupersedePlanDialog
        plan={supersededPlanOf(draft)}
        busy={saving}
        error={error}
        onAccept={() => acceptSupersede(draft)}
        onCancel={() => keepDraft(draft)}
      />
    );
  }

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={{ ...modalStyle, width: 460 }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ margin: '0 0 16px' }}>{t('training_plans.new_plan')}</h2>

        {mode === null ? (
          <>
            <p style={{ margin: '0 0 16px', color: secondaryTextColor, fontSize: 14 }}>{t('training_plans.new_plan_question')}</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button onClick={() => setMode('template')} style={choiceStyle}>
                <span style={{ fontWeight: 600 }}>{t('training_plans.from_template')}</span>
                <span style={{ color: secondaryTextColor, fontSize: 13 }}>{t('training_plans.from_template_hint')}</span>
              </button>
              <button onClick={() => setMode('scratch')} style={choiceStyle}>
                <span style={{ fontWeight: 600 }}>{t('training_plans.from_scratch')}</span>
                <span style={{ color: secondaryTextColor, fontSize: 13 }}>{t('training_plans.from_scratch_hint')}</span>
              </button>
            </div>
            <div style={{ ...modalActionsRowStyle, marginTop: 20 }}>
              <button onClick={onClose} style={secondaryBtnStyle}>{t('training_plans.cancel')}</button>
            </div>
          </>
        ) : (
          <>
            {mode === 'template' && (
              <>
                <FieldLabel>{t('training_plans.label_template')} *</FieldLabel>
                {presetTemplate ? (
                  <input value={presetTemplate.name} disabled style={{ ...inputStyle, opacity: 0.7 }} />
                ) : (
                  <select value={templateId} onChange={(e) => pickTemplate(e.target.value)} style={inputStyle} autoFocus>
                    <option value="">—</option>
                    {templates.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                )}
              </>
            )}

            <FieldLabel>{t('training_plans.label_member')} *</FieldLabel>
            {presetMember ? (
              <input value={presetMember.name} disabled style={{ ...inputStyle, opacity: 0.7 }} />
            ) : (
              <select value={memberId} onChange={(e) => setMemberId(e.target.value)} style={inputStyle} autoFocus={mode === 'scratch'}>
                <option value="">—</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            )}

            <FieldLabel>{t('training_plans.label_name')}{mode === 'scratch' ? ' *' : ''}</FieldLabel>
            <input
              value={name}
              onChange={(e) => { setName(e.target.value); setNameTouched(true); }}
              style={inputStyle}
            />

            {error && <p style={{ ...formFieldErrorStyle, color: errorTextColor, margin: '12px 0 0' }}>{error}</p>}

            <div style={{ ...modalActionsRowStyle, marginTop: 20 }}>
              <button onClick={onClose} style={secondaryBtnStyle} disabled={saving}>{t('training_plans.cancel')}</button>
              <button onClick={() => save()} style={primaryBtnStyle()} disabled={saving}>
                {saving ? t('training_plans.saving') : t('training_plans.create')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 13, fontWeight: 600, color: secondaryTextColor, margin: '12px 0 6px' }}>{children}</div>;
}

const inputStyle: React.CSSProperties = {
  ...inputControlColors,
  width: '100%', padding: '10px 12px',
  fontSize: 15, boxSizing: 'border-box',
};
const choiceStyle: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4,
  padding: '14px 16px', ...inputControlColors,
  cursor: 'pointer', textAlign: 'left', font: 'inherit',
};
