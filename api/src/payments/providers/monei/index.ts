import type { PaymentProvider } from '../../provider';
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
} from '../../types';
import { classifyProviderStatus } from '../../../domain/providerPaymentStatus';
import { MoneiClient } from './client';
import { chargePayload, verifyAndParseWebhook } from './webhook';

export class MoneiProvider implements PaymentProvider {
  private readonly client: MoneiClient;
  /** The keys a notification may be signed with: the API key signs a
   * payment's own callback, the webhook secret an account webhook. */
  private readonly signingKeys: string[];

  constructor(apiKey: string, webhookSecret: string, accountId?: string) {
    this.client = new MoneiClient(apiKey, accountId);
    this.signingKeys = [apiKey, webhookSecret];
  }

  async createPaymentRequest(params: CreatePaymentRequestParams): Promise<CreatePaymentRequestResult> {
    const payment = await this.client.createPayment({
      orderId: params.orderId,
      amount: params.amount,
      currency: params.currency,
      description: params.description,
      customer: { email: params.memberEmail },
      callbackUrl: params.notificationUrl,
      completeUrl: params.okUrl,
      cancelUrl: params.koUrl,
      // Lets Monei return paymentToken + sequenceId on the first CIT webhook
      // so the nightly MIT run (#184) has a token to charge.
      generatePaymentToken: true,
      // #4437: MONEI returns a `sequenceId` only for the first payment of a sequence, so a
      // Members App payer with no stored credentials has this payment open it (the token alone
      // cannot be charged by `executeRecurring()`). A payer who holds both gets no new sequence.
      ...(params.startRecurringSequence ? { sequence: { type: 'recurring' as const } } : {}),
    });

    if (!payment.id) {
      throw new Error('Monei createPayment returned no payment id');
    }

    return {
      providerOrderId: payment.id,
      checkoutUrl: payment.nextAction?.redirectUrl ?? '',
    };
  }

  /**
   * #788: MONEI's documented way to obtain a reusable token without charging —
   * `amount: 0` + `transactionType: 'VERIF'` + `generatePaymentToken: true`
   * (docs.monei.com/guides/save-payment-method). The verification still runs
   * the whole Card Input + `confirmPayment` flow on the hosted page, so the
   * `completed` webhook carries `paymentToken`/`sequenceId` exactly as a first
   * real payment does — which is what lets the webhook reuse one upsert for
   * both. Some acquirers answer a zero-amount verification with a small
   * authorisation they then void; that is the acquirer's behaviour, not a
   * second code path here, and it is on the go-to-production checklist to
   * confirm against the live account.
   */
  async createCardVerificationRequest(
    params: CreateCardVerificationParams,
  ): Promise<CreatePaymentRequestResult> {
    const payment = await this.client.createPayment({
      orderId: params.orderId,
      amount: 0,
      transactionType: 'VERIF',
      currency: params.currency,
      description: params.description,
      customer: { email: params.memberEmail },
      callbackUrl: params.notificationUrl,
      completeUrl: params.okUrl,
      cancelUrl: params.koUrl,
      generatePaymentToken: true,
      // The verified card is what the nightly run charges later, and MONEI
      // returns a `sequenceId` only for the first payment of a sequence
      // ("Mark the first payment of the series with the sequence parameter",
      // docs.monei.com/docs/guides/save-payment-method). Without it the
      // verification came back with no `sequenceId` and no card was stored
      // (seen on dev 2026-12-02, Register now with a MONEI test card).
      sequence: { type: 'recurring' },
    });

    if (!payment.id) {
      throw new Error('Monei createPayment (VERIF) returned no payment id');
    }

    return {
      providerOrderId: payment.id,
      checkoutUrl: payment.nextAction?.redirectUrl ?? '',
    };
  }

  async parseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer
  ): Promise<WebhookPayload> {
    return verifyAndParseWebhook(headers, rawBody, this.signingKeys);
  }

  async getPaymentStatus(providerRef: string): Promise<WebhookPayload> {
    return chargePayload(await this.client.getPayment(providerRef));
  }

  /**
   * #2480: MONEI refunds a captured payment by its id, with the amount in
   * cents; the answer is the payment itself, whose status reads `REFUNDED` or
   * `PARTIALLY_REFUNDED` once the money is on its way back. The refund has no
   * id of its own, so the payment id is the reference kept for it.
   */
  async refundPayment(params: RefundPaymentParams): Promise<RefundPaymentResult> {
    const payment = await this.client.refundPayment(params.providerRef, {
      amount: params.amount,
      refundReason: 'requested_by_customer',
    });
    return {
      providerStatus: typeof payment.status === 'string' ? payment.status : null,
      providerRefundRef: payment.id ?? params.providerRef,
      errorCode: payment.statusCode ?? null,
      errorMessage: payment.statusMessage ?? null,
    };
  }

  /**
   * #2480 follow-up: MONEI keeps the total refunded on the payment itself
   * (`refundedAmount`, in cents). A fully refunded payment that omits it is
   * read as its whole amount; a partially refunded one that omits it is an
   * unknown (`null`), never zero.
   */
  async getRefundedAmount(providerRef: string): Promise<RefundedAmountResult> {
    const payment = await this.client.getPayment(providerRef);
    const providerStatus = typeof payment.status === 'string' ? payment.status : null;
    let refundedAmount: number | null = null;
    if (typeof payment.refundedAmount === 'number' && Number.isFinite(payment.refundedAmount)) {
      refundedAmount = payment.refundedAmount;
    } else if (String(providerStatus).toUpperCase() === 'REFUNDED' && typeof payment.amount === 'number') {
      refundedAmount = payment.amount;
    } else if (String(providerStatus).toUpperCase() !== 'PARTIALLY_REFUNDED') {
      refundedAmount = 0;
    }
    return { providerStatus, refundedAmount };
  }

  async executeRecurring(params: ExecuteRecurringParams): Promise<ExecuteRecurringResult> {
    const payment = await this.client.createRecurringPayment({
      orderId: params.orderId,
      amount: params.amount,
      currency: params.currency,
      paymentToken: params.paymentToken,
      // #3727: MONEI's payment description (never the statement descriptor).
      ...(params.description ? { description: params.description } : {}),
      // #4140: MONEI validates the lowercase value; `'RECURRING'` was answered HTTP 400.
      sequence: {
        type: 'recurring',
        id: params.sequenceId,
      },
    });

    const success = payment.status === 'SUCCEEDED';

    return {
      success,
      providerRef: payment.id,
      responseCode: payment.statusCode ?? null,
      responseMessage: payment.statusMessage ?? null,
      errorCode: success ? null : (payment.statusCode ?? null),
      errorMessage: success ? null : (payment.statusMessage ?? null),
      providerStatus: typeof payment.status === 'string' ? payment.status : null,
    };
  }

  /**
   * #4124: MONEI confirms a created payment server-side with a `paymentToken` saved from a
   * previous payment (`POST /payments/{id}/confirm`). The answer is the payment: `SUCCEEDED` /
   * `FAILED` when the issuer answered at once, or still `PENDING` with `nextAction.redirectUrl`
   * when the cardholder must pass a 3-D Secure challenge, after which MONEI sends them to the
   * payment's own `completeUrl`. A `nextAction` on a payment that already has an outcome is only
   * MONEI's way back to the return page, so it is not reported as a challenge.
   */
  async confirmWithSavedMethod(params: ConfirmWithSavedMethodParams): Promise<ConfirmWithSavedMethodResult> {
    const payment = await this.client.confirmPayment(params.providerRef, { paymentToken: params.paymentToken });
    const providerStatus = typeof payment.status === 'string' ? payment.status : null;
    const inFlight = classifyProviderStatus(providerStatus) === 'in_flight';
    const redirect = payment.nextAction?.redirectUrl;
    return {
      providerStatus,
      redirectUrl: inFlight && typeof redirect === 'string' && redirect !== '' ? redirect : null,
      errorCode: payment.statusCode ?? null,
      errorMessage: payment.statusMessage ?? null,
    };
  }
}
