// #3743: the one rule between Online product, Mandatory online and Mandatory.
import { describe, expect, it } from 'vitest';
import { decideProductOnlineFlags } from '../domain/productOnlineFlags';

const flags = (mandatory: boolean, online_product: boolean, mandatory_online: boolean) =>
  ({ mandatory, online_product, mandatory_online });

describe('decideProductOnlineFlags (#3743)', () => {
  it('keeps every flag off by default (existing Products are unchanged)', () => {
    expect(decideProductOnlineFlags({})).toEqual({ ok: true, value: flags(false, false, false) });
  });

  it('absent keeps the stored values', () => {
    expect(decideProductOnlineFlags({}, flags(false, true, true))).toEqual({ ok: true, value: flags(false, true, true) });
    expect(decideProductOnlineFlags({}, flags(true, false, false))).toEqual({ ok: true, value: flags(true, false, false) });
  });

  it('enabling Online product clears a stored Mandatory', () => {
    expect(decideProductOnlineFlags({ online_product: true }, flags(true, false, false)))
      .toEqual({ ok: true, value: flags(false, true, false) });
  });

  it('turning Online product off clears a stored Mandatory online', () => {
    expect(decideProductOnlineFlags({ online_product: false }, flags(false, true, true)))
      .toEqual({ ok: true, value: flags(false, false, false) });
  });

  it('enabling Mandatory online clears a stored Mandatory once the Product is online', () => {
    expect(decideProductOnlineFlags({ online_product: true, mandatory_online: true }, flags(true, false, false)))
      .toEqual({ ok: true, value: flags(false, true, true) });
  });

  it('refuses a request that names both mandatory flags', () => {
    expect(decideProductOnlineFlags({ mandatory: true, mandatory_online: true, online_product: true }))
      .toMatchObject({ ok: false, code: 'mandatory_online_excludes_mandatory' });
  });

  it('refuses Mandatory on an Online product', () => {
    expect(decideProductOnlineFlags({ mandatory: true }, flags(false, true, false)))
      .toMatchObject({ ok: false, code: 'online_product_not_mandatory' });
  });

  it('refuses Mandatory online on a Product that is not online', () => {
    expect(decideProductOnlineFlags({ mandatory_online: true }))
      .toMatchObject({ ok: false, code: 'mandatory_online_requires_online_product' });
  });
});
