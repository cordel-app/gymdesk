import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { SupersedePlanDialog, supersedeConflictOf, supersededPlanOf } from '@/components/SupersedePlanDialog';

// #4723 / #4724 — the one confirmation of superseding a member's active Training Plan.

const messages = (l: string) => JSON.parse(readFileSync(resolve(__dirname, `../../locales/base/${l}.json`), 'utf8'));
const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

function render(locale: string, props: Partial<React.ComponentProps<typeof SupersedePlanDialog>> = {}) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages(locale)} timeZone="UTC">
      <SupersedePlanDialog plan={{ name: 'Strength', count: 1 }} busy={false} onAccept={() => {}} onCancel={() => {}} {...props} />
    </NextIntlClientProvider>,
  );
}
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]);

describe('SupersedePlanDialog', () => {
  it.each([['en', ['Cancel', 'Accept']], ['es', ['Cancelar', 'Aceptar']], ['ca', ['Cancel·la', 'Accepta']]])(
    'has exactly Cancel and Accept, and names the plan (%s)', (locale, labels) => {
      expect(buttons(render(locale))).toEqual(labels);
      for (const count of [1, 3]) {
        const html = render(locale, { plan: { name: 'Strength', count } });
        expect(html).toContain('&quot;Strength&quot;');
        expect(html).not.toMatch(/\{|plural|conflict_message/);
        if (count === 3) expect(html).toContain('3');
      }
    });

  it('spells no colour outside a theme variable, but the overlay and shadow', () => {
    const html = render('en', { error: 'Boom' });
    const styles = [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1]).join(';');
    const bare = styles.replace(/var\((?:[^()]|\([^()]*\))*\)/g, '').replace(/rgba\(0,\s*0,\s*0,[^)]*\)/g, '');
    expect(bare).not.toMatch(/#[0-9a-f]{3,8}\b|rgb/i);
  });

  it('shows a failed request inside the open dialog, and disables both answers while busy', () => {
    expect(render('en', { error: 'Boom' })).toMatch(/role="alert"[^>]*>Boom</);
    expect(render('en', { busy: true }).match(/disabled=""/g)).toHaveLength(2);
  });

  it('draws nothing without a plan', () => expect(render('en', { plan: null })).toBe(''));

  it('clicking outside is Cancel', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const overlay = ConfirmDialog({ open: true, message: 'm', cancelLabel: 'c', confirmLabel: 'ok', onCancel, onConfirm })!;
    (overlay.props as any).onClick();
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe('what the API answers', () => {
  it('reads the plan and the count, and nothing when no plan is active', () => {
    expect(supersededPlanOf({ current_plan: { name: 'A' }, active_count: 2 })).toEqual({ name: 'A', count: 2 });
    expect(supersededPlanOf({ current_plan: null, active_count: 0 })).toBeNull();
  });
  it('is a conflict only for 409 active_plan_exists', () => {
    const body = { code: 'active_plan_exists', current_plan: { name: 'A' }, active_count: 1 };
    expect(supersedeConflictOf({ status: 409, body })).toEqual({ name: 'A', count: 1 });
    expect(supersedeConflictOf({ status: 409, body: { code: 'not_draft' } })).toBeNull();
    expect(supersedeConflictOf({ status: 500, body: {} })).toBeNull();
  });
});

describe('every activation flow uses it', () => {
  it.each([
    'app/[locale]/training-plans/NewTrainingPlanDialog.tsx',
    'app/[locale]/training-plans/page.tsx',
    'app/[locale]/members/MemberTrainingPlansModal.tsx',
  ])('%s', (file) => {
    expect(src(file)).toContain('<SupersedePlanDialog');
    expect(src(file)).not.toContain('window.confirm');
  });
  it('New Training Plan offers no start date', () => {
    expect(src('app/[locale]/training-plans/NewTrainingPlanDialog.tsx')).not.toMatch(/type="date"|start_date/);
  });
});
