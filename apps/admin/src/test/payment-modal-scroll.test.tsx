// #4573 — a Save & Pay / Pay now summary taller than the viewport scrolls inside the dialog:
// the dialog is capped at the viewport, only the content between the header and the
// Cancel/Save footer scrolls, and the footer stays outside that scroll so it is always
// reachable. A dialog that does not opt in keeps its previous markup.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CrudModal } from '@/components/CrudModal';

const render = (scrollBody?: boolean) => renderToStaticMarkup(createElement(CrudModal, {
  open: true, title: 'Review your changes', cancelLabel: 'Cancel', saveLabel: 'Save & Pay',
  onCancel: () => {}, onSave: () => {}, scrollBody,
  children: createElement('p', { id: 'summary' }, 'long summary'),
}));

describe('#4573 scrollable payment modal', () => {
  it('caps the dialog at the viewport and scrolls only its body, the actions outside it', () => {
    const html = render(true);
    expect(html).toMatch(/<div style="[^"]*display:flex;flex-direction:column;max-height:100%[^"]*" data-crud-modal-scroll="">/);
    expect(html).toMatch(/<div data-crud-modal-body="true" style="[^"]*min-height:0;overflow-y:auto/);
    const body = html.indexOf('data-crud-modal-body');
    const summary = html.indexOf('id="summary"');
    const cancel = html.indexOf('>Cancel</button>');
    const save = html.indexOf('>Save &amp; Pay</button>');
    expect(body).toBeLessThan(summary);
    // The body closes before the actions row, so Cancel / Save never scroll away.
    expect(html.slice(summary, cancel)).toContain('</div>');
    expect(cancel).toBeGreaterThan(summary);
    expect(save).toBeGreaterThan(cancel);
  });

  it('leaves a modal that does not opt in unchanged', () => {
    const html = render(false);
    expect(html).not.toContain('data-crud-modal-body');
    expect(html).not.toContain('data-crud-modal-scroll');
    expect(html).not.toContain('max-height');
  });

  it('is the shared payment modal both Save & Pay and Pay now render that opts in', () => {
    const src = readFileSync(join(__dirname, '..', 'components', 'PaymentModal.tsx'), 'utf8');
    expect(src).toMatch(/<CrudModal[\s\S]*?\n\s+scrollBody\n/);
  });
});
