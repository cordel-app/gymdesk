import { describe, expect, it } from 'vitest';
import { paymentActorLabel } from '../app/[locale]/payments/billing-events/paymentActorLabel';

// #3605: a job reads its locale key, a person their stored name, nobody `—`.
describe('paymentActorLabel', () => {
  const t = (k: string) => `t:${k}`;
  it('a job reads Job', () => {
    expect(paymentActorLabel({ actor: null, actor_is_job: true }, t)).toBe('t:billing_events_page.actor_job');
  });
  it('a person reads their name', () => {
    expect(paymentActorLabel({ actor: 'Pedro', actor_is_job: false }, t)).toBe('Pedro');
  });
  it('nobody reads a dash', () => {
    expect(paymentActorLabel({ actor: null, actor_is_job: false }, t)).toBe('—');
    expect(paymentActorLabel({}, t)).toBe('—');
  });
});
