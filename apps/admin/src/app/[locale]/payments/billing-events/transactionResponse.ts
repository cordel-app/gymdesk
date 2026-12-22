/**
 * #4694: what the *Code* and *Message* columns of a Payment Transaction show — the provider's own
 * response, on a successful transaction as on a failed one. Each value stands alone: a missing one
 * is the empty placeholder, never filled from the other. A completed transaction's response is
 * never styled as an error.
 */
export interface TransactionResponse {
  status: string;
  response_code: string | null;
  response_message: string | null;
}

const EMPTY = '—';

export function transactionResponseCells(tx: TransactionResponse): { code: string; message: string; isError: boolean } {
  return {
    code: tx.response_code || EMPTY,
    message: tx.response_message || EMPTY,
    isError: tx.status !== 'completed' && !!(tx.response_code || tx.response_message),
  };
}
