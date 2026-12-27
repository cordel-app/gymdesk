// #4821 — the scratch-vs-template choice of the New Nutrition / Training Plan dialogs follows the Theme.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { FormControlThemeStyles } from '@/components/FormControlThemeStyles';
import { ToastProvider } from '@/components/Toast';
import { NewNutritionPlanDialog } from '@/app/[locale]/nutrition/NewNutritionPlanDialog';
import { NewTrainingPlanDialog } from '@/app/[locale]/training-plans/NewTrainingPlanDialog';

vi.mock('@/lib/apiClient', () => ({ useApiClient: () => ({ apiFetch: async () => [] }) }));

const messages = JSON.parse(readFileSync(resolve(__dirname, '../../locales/base/en.json'), 'utf8'));
const noop = () => {};

function render(node: React.ReactElement) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC"><ToastProvider>{node}</ToastProvider></NextIntlClientProvider>,
  );
}
/** What is left of a stylesheet once every theme variable and black shadow is taken out. */
const bare = (css: string) => css.replace(/var\((?:[^()]|\([^()]*\))*\)/g, '').replace(/rgba\(0,\s*0,\s*0,[^)]*\)/g, '');
const COLOUR = /#[0-9a-f]{3,8}\b|rgb|\bwhite\b|\bblack\b/i;

describe.each([
  ['nutrition', <NewNutritionPlanDialog open onClose={noop} onCreated={noop} />, messages.nutrition_plans],
  ['training', <NewTrainingPlanDialog open onClose={noop} onCreated={noop} />, messages.training_plans],
])('New %s plan dialog', (_name, node, strings) => {
  const html = render(node);

  it('spells no colour outside a theme variable', () => {
    const styles = [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1]).join(';');
    expect(bare(styles)).not.toMatch(COLOUR);
  });

  it('offers both options on the card surface, in the text colours that go with it', () => {
    const cards = [...html.matchAll(/<button[^>]*class="gd-choice-card"[^>]*>.*?<\/button>/g)].map((m) => m[0]);
    expect(cards).toHaveLength(2);
    [['from_template', 'from_template_hint'], ['from_scratch', 'from_scratch_hint']].forEach(([title, hint], i) => {
      expect(cards[i]).toContain(`>${strings[title]}<`);
      expect(cards[i]).toContain(`>${strings[hint]}<`);
      expect(cards[i]).toMatch(/background:var\(--gd-card-bg/);
      expect(cards[i]).toMatch(/[;"]color:var\(--gd-color-body/);
      expect(cards[i]).toMatch(/[;"]color:var\(--gd-text-secondary/);
    });
  });
});

it('hover and keyboard focus are painted app-wide from the Theme', () => {
  const css = renderToStaticMarkup(<FormControlThemeStyles />);
  expect(css).toMatch(/\.gd-choice-card:hover[^{]*\{[^}]*var\(--gd-link/);
  expect(css).toMatch(/\.gd-choice-card:focus-visible[^{]*\{[^}]*outline:[^}]*var\(--gd-link/);
});
