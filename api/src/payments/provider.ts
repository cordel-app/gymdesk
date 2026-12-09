import type {
  CreateCardVerificationParams,
  CreatePaymentRequestParams,
  CreatePaymentRequestResult,
  WebhookPayload,
  ExecuteRecurringParams,
  ExecuteRecurringResult,
  RefundPaymentParams,
  RefundPaymentResult,
  RefundedAmountResult,
  ConfirmWithSavedMethodParams,
  ConfirmWithSavedMethodResult,
} from './types';

export interface PaymentProvider {
  createPaymentRequest(params: CreatePaymentRequestParams): Promise<CreatePaymentRequestResult>;
  /**
   * #788: tokenise a card without charging it. Returns the same shape as
   * `createPaymentRequest` — the hosted page renders whatever `providerOrderId`
   * names, verification or charge — but takes no amount.
   */
  createCardVerificationRequest(
    params: CreateCardVerificationParams
  ): Promise<CreatePaymentRequestResult>;
  parseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer
  ): Promise<WebhookPayload>;
  executeRecurring(params: ExecuteRecurringParams): Promise<ExecuteRecurringResult>;
  /**
   * #4124: confirms a payment the hosted checkout created with the payer's stored token, the
   * payer being present. Unlike `executeRecurring()` (merchant-initiated, no authentication) the
   * provider may ask for a challenge, reported as `redirectUrl`. Throws when the provider cannot
   * be reached or refuses the request outright (the attempt keeps an unknown outcome).
   */
  confirmWithSavedMethod(params: ConfirmWithSavedMethodParams): Promise<ConfirmWithSavedMethodResult>;
  /**
   * #2087: reads a payment back from the provider by its own id (our
   * `provider_ref`), in the same shape `parseWebhook()` produces. It is what
   * the hosted page's confirmation and the cleanup settle from — the provider's
   * answer, never a status a browser sent. Throws when the provider cannot be
   * reached or does not know the id.
   */
  getPaymentStatus(providerRef: string): Promise<WebhookPayload>;
  /**
   * #2480: returns money of a collected payment, in whole or in part. Answers
   * the provider's own status; throws when the provider cannot be reached or
   * refuses the request outright (the caller keeps its refund pending/failed).
   */
  refundPayment(params: RefundPaymentParams): Promise<RefundPaymentResult>;
  /**
   * #2480 follow-up: reads back how much of a payment the provider has refunded, so a
   * refund left pending (no answer, or an answer still in flight) can be
   * settled from the provider's own record. Throws when the provider cannot
   * be reached.
   */
  getRefundedAmount(providerRef: string): Promise<RefundedAmountResult>;
}
