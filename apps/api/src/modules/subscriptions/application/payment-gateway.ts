import { Injectable } from '@nestjs/common';
import type { InvoiceRow } from '../infrastructure/schema';
import { PlatformSettingsService } from './platform-settings.service';

export interface PaymentOption {
  method: 'manual' | 'gateway';
  instructions: string;
  /** Hosted checkout URL when a gateway is configured. */
  checkoutUrl?: string;
}

/**
 * How a tenant pays an invoice. Phase 05 ships the manual implementation (bank transfer/UPI instructions, payment
 * recorded by platform staff). An online gateway implements the same port once an account exists.
 */
export interface PaymentGateway {
  paymentOptionFor(invoice: InvoiceRow | null): Promise<PaymentOption>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');

@Injectable()
export class ManualPaymentGateway implements PaymentGateway {
  constructor(private readonly settings: PlatformSettingsService) {}

  async paymentOptionFor(invoice: InvoiceRow | null): Promise<PaymentOption> {
    const { text } = await this.settings.get('billing.paymentInstructions');
    return {
      method: 'manual',
      instructions: invoice ? `${text}\nPlease quote invoice ${invoice.number}.` : text,
    };
  }
}
