'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { SupersedePlanDialog, supersedeConflictOf, type SupersededPlan } from '@/components/SupersedePlanDialog';
import { StatusBadge } from '@/components/StatusBadge';
import { btnSmall, modalStyle, overlayStyle, primaryBtnStyle, dangerBtnSmall } from '@/components/ui';
import { assignmentName } from '@/lib/assignedTrainingPlanDisplay';
import { TrainingPlanEditorModal } from './TrainingPlanEditorModal';
import { inputControlColors, secondaryBtnSmall, secondaryBtnStyle } from '@/components/formChrome';

interface TemplateOption { id: number; name: string; status: string }
interface Assignment {
  id: number; training_plan_id: number; training_plan_name: string; name: string | null; status: 'active' | 'completed' | 'cancelled';
  start_date: string | null; end_date: string | null; created_at: string;
}

type AssignMode = 'template' | 'scratch';

export function MemberTrainingPlansModal({ memberId, memberName, onClose }: { memberId: number; memberName: string; onClose: () => void }) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<AssignMode>('template');
  const [templateId, setTemplateId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supersede, setSupersede] = useState<SupersededPlan | null>(null);
  const [editingPlan, setEditingPlan] = useState<Assignment | null>(null);

  const base = `/members/${memberId}/member-training-plans`;

  async function load() {
    setLoading(true);
    try {
      const [as, tpls] = await Promise.all([
        apiFetch<Assignment[]>(base),
        apiFetch<TemplateOption[]>('/training-plan-templates?status=active'),
      ]);
      setAssignments(as); setTemplates(tpls);
    } catch (err: any) { toast(err.message ?? t('member_training_plans.error_generic')); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, [memberId]);

  async function assign(confirm = false) {
    if (mode === 'template' && !templateId) { setError(t('member_training_plans.error_no_template')); return; }
    if (mode === 'scratch' && !name.trim()) { setError(t('member_training_plans.error_required')); return; }
    setSaving(true); setError(null);
    const body: any = mode === 'template'
      ? { template_id: parseInt(templateId, 10) }
      : { name: name.trim(), description: description.trim() || null };
    try {
      await apiFetch(base, { method: 'POST', body: JSON.stringify({ ...body, confirm }) });
      setSupersede(null);
      setTemplateId(''); setName(''); setDescription('');
      load();
    } catch (err: any) {
      // #2573: one active plan per member; the same confirmation as the New Training Plan dialog.
      const plan = supersedeConflictOf(err);
      if (plan) setSupersede(plan);
      else setError(err.message ?? t('member_training_plans.error_generic'));
    }
    finally { setSaving(false); }
  }

  async function setStatus(a: Assignment, status: 'completed' | 'cancelled') {
    try { await apiFetch(`${base}/${a.id}`, { method: 'PATCH', body: JSON.stringify({ status }) }); load(); }
    catch (err: any) { toast(err.message ?? t('member_training_plans.error_generic')); }
  }

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={{ ...modalStyle, width: 720 }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ margin: '0 0 4px' }}>{t('member_training_plans.title')}</h2>
        <p style={{ margin: '0 0 20px', color: '#666', fontSize: 14 }}>{memberName}</p>

        {loading ? (
          <p style={{ color: '#666' }}>{t('member_training_plans.loading')}</p>
        ) : assignments.length === 0 ? (
          <p style={{ color: '#666' }}>{t('member_training_plans.empty')}</p>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 20 }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid #eee' }}>
                <th style={th}>{t('member_training_plans.col_plan')}</th>
                <th style={th}>{t('member_training_plans.col_status')}</th>
                <th style={th}>{t('member_training_plans.col_start_date')}</th>
                <th style={th}>{t('member_training_plans.col_end_date')}</th>
                <th style={{ ...th, width: 220 }} />
              </tr>
            </thead>
            <tbody>
              {assignments.map((a) => (
                <tr key={a.id} style={{ borderBottom: '1px solid #f4f4f4' }}>
                  <td style={td}>{assignmentName(a.name)}</td>
                  <td style={td}><StatusBadge status={a.status} label={a.status} /></td>
                  <td style={td}>{a.start_date ?? '—'}</td>
                  <td style={td}>{a.end_date ?? t('training_plans.open_ended')}</td>
                  <td style={{ ...td, display: 'flex', gap: 6 }}>
                    <button onClick={() => setEditingPlan(a)} style={btnSmall('#1e7e40')}>{t('member_training_plans.view_edit')}</button>
                    {a.status === 'active' && (
                      <>
                        <button onClick={() => setStatus(a, 'completed')} style={secondaryBtnSmall}>{t('member_training_plans.mark_completed')}</button>
                        <button onClick={() => setStatus(a, 'cancelled')} style={dangerBtnSmall()}>{t('member_training_plans.mark_cancelled')}</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div style={{ borderTop: '1px solid #eee', paddingTop: 16 }}>
          <p style={{ margin: '0 0 10px', fontWeight: 600, fontSize: 14 }}>{t('member_training_plans.assign_heading')}</p>
          <div style={{ display: 'flex', gap: 16, marginBottom: 10 }}>
            <label style={{ fontSize: 14, display: 'flex', gap: 6, alignItems: 'center' }}>
              <input type="radio" checked={mode === 'template'} onChange={() => setMode('template')} /> {t('member_training_plans.from_template')}
            </label>
            <label style={{ fontSize: 14, display: 'flex', gap: 6, alignItems: 'center' }}>
              <input type="radio" checked={mode === 'scratch'} onChange={() => setMode('scratch')} /> {t('member_training_plans.from_scratch')}
            </label>
          </div>

          {mode === 'template' ? (
            <select value={templateId} onChange={(e) => setTemplateId(e.target.value)} style={{ ...input, width: 280 }}>
              <option value="">—</option>
              {templates.map((tpl) => <option key={tpl.id} value={tpl.id}>{tpl.name}</option>)}
            </select>
          ) : (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('member_training_plans.label_name')} style={{ ...input, width: 220 }} />
              <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('member_training_plans.label_description')} style={{ ...input, width: 280 }} />
            </div>
          )}

          <div style={{ marginTop: 12 }}>
            <button onClick={() => assign()} style={primaryBtnStyle()} disabled={saving}>
              {saving ? t('member_training_plans.saving') : t('member_training_plans.assign')}
            </button>
          </div>
          {error && <p style={{ color: '#c0392b', margin: '10px 0 0', fontSize: 14 }}>{error}</p>}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 24 }}>
          <button onClick={onClose} style={secondaryBtnStyle}>{t('member_training_plans.close')}</button>
        </div>

        <SupersedePlanDialog plan={supersede} busy={saving} error={error}
          onAccept={() => assign(true)} onCancel={() => { setSupersede(null); setError(null); }} />

        {editingPlan && (
          <TrainingPlanEditorModal
            memberId={memberId}
            planId={editingPlan.training_plan_id}
            planName={editingPlan.training_plan_name}
            onClose={() => setEditingPlan(null)}
          />
        )}
      </div>
    </div>
  );
}

const th: React.CSSProperties = { padding: '8px 10px', fontSize: 13, fontWeight: 600, color: '#555' };
const td: React.CSSProperties = { padding: '8px 10px', fontSize: 14 };
const input: React.CSSProperties = { ...inputControlColors, padding: '8px 10px', fontSize: 14, boxSizing: 'border-box' };
