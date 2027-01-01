// #4897: what the confirmation of a Default Payment Method change tells staff.
import { describe, expect, it } from 'vitest';
import { defaultPaymentMethodConfirmation } from '../app/[locale]/members/defaultPaymentMethod';

const say = (pays: boolean, card: boolean, selected: string) =>
  defaultPaymentMethodConfirmation({ pays_own_events: pays, has_stored_card: card }, selected);

describe('defaultPaymentMethodConfirmation', () => {
  it('names the events that move and the ones that do not, and says Automated may charge those already due', () => {
    const message = 'default_payment_method_confirm_message';
    expect(say(true, true, 'cash')).toEqual({ message, notes: ['default_payment_method_confirm_resolved'] });
    expect(say(true, true, 'automated')).toEqual({
      message, notes: ['default_payment_method_confirm_resolved', 'default_payment_method_confirm_due'],
    });
  });

  it('warns about a missing card for Automated only', () => {
    expect(say(true, false, 'automated').notes).toContain('default_payment_method_confirm_no_card');
    expect(say(true, false, 'automated').notes).not.toContain('default_payment_method_confirm_due');
    expect(say(true, false, 'cash').notes).not.toContain('default_payment_method_confirm_no_card');
  });

  it('promises no change of Billing Events when a Family Owner pays them', () => {
    expect(say(false, false, 'automated')).toEqual({ message: 'default_payment_method_confirm_message_family', notes: [] });
  });
});
