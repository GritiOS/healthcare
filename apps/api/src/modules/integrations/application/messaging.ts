import { Injectable, OnModuleInit } from '@nestjs/common';
import { DatabaseService, Db } from '../../../platform/database';
import { AppError, Errors } from '../../../platform/http';
import { ChannelSender, NotificationChannels, NotificationService } from '../../../platform/notifications';
import { msg91, whatsapp } from '../domain/providers';
import { CredentialsVault } from './vault.service';

/**
 * R16-34: SMS (MSG91) and WhatsApp (Cloud API) senders for the notification service. A channel is ready when the
 * organization saved and enabled credentials and mapped the template; otherwise messages stay skipped as before.
 */
@Injectable()
export class MessagingAdapters implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly vault: CredentialsVault,
    private readonly channels: NotificationChannels,
    private readonly notifications: NotificationService,
  ) {}

  onModuleInit(): void {
    const sms: ChannelSender = {
      ready: async (db) => !!(await this.vault.load(db, 'msg91'))?.row.isEnabled,
      send: async (db, n, message) => {
        const saved = (await this.vault.load(db, 'msg91'))!;
        const templateId = (saved.settings.templates as Record<string, string> | undefined)?.[n.template];
        if (!templateId) throw new Error(`No DLT template mapped for ${n.template}`);
        return {
          providerMessageId: await msg91.send(this.vault.base('msg91'), saved.secrets.authKey!, {
            templateId,
            mobile: n.recipient,
            text: message.text,
          }),
        };
      },
    };
    const wa: ChannelSender = {
      ready: async (db) => !!(await this.vault.load(db, 'whatsapp_cloud'))?.row.isEnabled,
      send: async (db, n, message) => {
        const saved = (await this.vault.load(db, 'whatsapp_cloud'))!;
        const template = (
          saved.settings.templates as Record<string, { name: string; language: string }> | undefined
        )?.[n.template];
        if (!template) throw new Error(`No WhatsApp template mapped for ${n.template}`);
        return {
          providerMessageId: await whatsapp.send(
            this.vault.base('whatsapp_cloud'),
            saved.secrets.accessToken!,
            String(saved.settings.phoneNumberId),
            { to: n.recipient, template, text: message.text },
          ),
        };
      },
    };
    this.channels.register('sms', sms);
    this.channels.register('whatsapp', wa);
  }

  private async checkToken(db: Db, provider: 'msg91' | 'whatsapp_cloud', token: string) {
    const saved = await this.vault.load(db, provider);
    if (!saved || saved.row.callbackToken !== token) throw Errors.notFound('Callback');
    return saved;
  }

  /** MSG91 delivery report: `{ requestId, status }` items (status 1 delivered, 2 failed, 9 failed by DND). */
  async smsReceipts(tenantId: string, token: string, body: unknown) {
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.checkToken(db, 'msg91', token);
      const items = (Array.isArray(body) ? body : [body]) as {
        requestId?: string;
        status?: string | number;
      }[];
      let updated = 0;
      for (const it of items) {
        if (!it?.requestId) continue;
        const status = String(it.status) === '1' ? 'delivered' : 'failed';
        updated += await this.notifications.recordReceipt(db, it.requestId, status);
      }
      return { updated };
    });
  }

  /** WhatsApp status callbacks, signed with the app secret (X-Hub-Signature-256). */
  async whatsappReceipts(tenantId: string, token: string, rawBody: Buffer, signature: string | undefined) {
    return this.db.tenantTransaction(tenantId, async (db) => {
      const saved = await this.checkToken(db, 'whatsapp_cloud', token);
      if (!saved.secrets.appSecret || !whatsapp.signatureOk(saved.secrets.appSecret, rawBody, signature))
        throw new AppError('unauthenticated', 'Bad signature.');
      const body = JSON.parse(rawBody.toString('utf8')) as {
        entry?: { changes?: { value?: { statuses?: { id: string; status: string }[] } }[] }[];
      };
      let updated = 0;
      for (const e of body.entry ?? [])
        for (const c of e.changes ?? [])
          for (const s of c.value?.statuses ?? []) {
            const status =
              s.status === 'read'
                ? 'read'
                : s.status === 'delivered'
                  ? 'delivered'
                  : s.status === 'failed'
                    ? 'failed'
                    : null;
            if (status) updated += await this.notifications.recordReceipt(db, s.id, status);
          }
      return { updated };
    });
  }

  /** WhatsApp's subscription check: echoes the challenge when the token matches. */
  async whatsappVerify(
    tenantId: string,
    token: string,
    mode?: string,
    verifyToken?: string,
    challenge?: string,
  ) {
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.checkToken(db, 'whatsapp_cloud', token);
      if (mode !== 'subscribe' || verifyToken !== token || !challenge) throw Errors.notFound('Callback');
      return challenge;
    });
  }
}
