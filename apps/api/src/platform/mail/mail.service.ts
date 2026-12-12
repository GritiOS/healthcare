import { Inject, Injectable, Logger } from '@nestjs/common';
import nodemailer, { Transporter } from 'nodemailer';
import { ENV, Env } from '../config/env';

export interface MailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** Files rendered at send time (for example a prescription PDF, Phase 11). */
  attachments?: MailAttachment[];
}

/**
 * Email delivery port (Phase 04). Phase 08 builds the notification service on top of it.
 * Transports: smtp (any provider, including free tiers), log (local/test/dev: prints to the log), memory (tests).
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter?: Transporter;
  /** Messages captured by the memory transport (tests only). */
  readonly outbox: MailMessage[] = [];

  constructor(@Inject(ENV) private readonly env: Env) {
    if (env.MAIL_TRANSPORT === 'smtp') this.transporter = nodemailer.createTransport(env.SMTP_URL);
  }

  async send(message: MailMessage): Promise<void> {
    switch (this.env.MAIL_TRANSPORT) {
      case 'memory':
        this.outbox.push(message);
        return;
      case 'log':
        // Local development only (enforced by env validation): links must be visible to the developer.
        this.logger.log(
          {
            to: message.to,
            subject: message.subject,
            attachments: message.attachments?.map((a) => a.filename),
          },
          `\n${message.text}`,
        );
        return;
      case 'smtp':
        await this.transporter!.sendMail({ from: this.env.MAIL_FROM, ...message });
    }
  }
}
