import { Injectable } from '@nestjs/common';
import type { MailMessage } from '../../../platform/mail';

/**
 * Plain-text account emails. They contain links only — never clinical or personal data beyond the recipient's
 * own name (SECURITY_COMPLIANCE.md §8).
 */
@Injectable()
export class MailTemplates {
  passwordReset(user: { email: string; name: string }, link: string): MailMessage {
    return {
      to: user.email,
      subject: 'Reset your password',
      text: `Hello ${user.name},\n\nUse this link within 30 minutes to choose a new password:\n${link}\n\nIf you did not ask for this, ignore this email; your password stays the same.\n`,
    };
  }

  invitation(to: { email: string; name: string }, organization: string, link: string): MailMessage {
    return {
      to: to.email,
      subject: `You are invited to ${organization}`,
      text: `Hello ${to.name},\n\nYou have been invited to join ${organization} on the Hospital Platform.\nAccept the invitation within 7 days:\n${link}\n`,
    };
  }

  platformAccess(to: { email: string; name: string }, link: string | null): MailMessage {
    return {
      to: to.email,
      subject: 'Platform administration access',
      text: link
        ? `Hello ${to.name},\n\nYou have been given platform administration access. Set your password within 72 hours:\n${link}\n\nAn authenticator app is required at first sign-in.\n`
        : `Hello ${to.name},\n\nYou have been given platform administration access. Sign in with your existing account.\n`,
    };
  }
}
