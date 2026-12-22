import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { transactionResponseCells } from '../app/[locale]/payments/billing-events/transactionResponse';

const src = readFileSync(join(__dirname, '..', 'app', '[locale]', 'payments', 'billing-events', 'BillingEventExpandedRow.tsx'), 'utf-8');

describe('#4694 Code and Message of a Payment Transaction', () => {
  it('shows both values apart, on a failed and on a successful transaction', () => {
    expect(transactionResponseCells({ status: 'failed', response_code: 'E202', response_message: 'Transacción rechazada por el banco emisor' }))
      .toEqual({ code: 'E202', message: 'Transacción rechazada por el banco emisor', isError: true });
    expect(transactionResponseCells({ status: 'completed', response_code: 'E000', response_message: 'Transaction approved' }))
      .toEqual({ code: 'E000', message: 'Transaction approved', isError: false });
  });

  it('leaves a missing value empty without borrowing the other', () => {
    expect(transactionResponseCells({ status: 'failed', response_code: 'E202', response_message: null })).toMatchObject({ code: 'E202', message: '—' });
    expect(transactionResponseCells({ status: 'failed', response_code: null, response_message: 'Declined' })).toMatchObject({ code: '—', message: 'Declined' });
    expect(transactionResponseCells({ status: 'pending', response_code: null, response_message: null })).toEqual({ code: '—', message: '—', isError: false });
  });

  it('replaces the Reason column with Code and Message', () => {
    expect(src).toContain("'col_tx_code', 'col_tx_message'");
    expect(src).not.toContain('col_tx_reason');
  });
});
