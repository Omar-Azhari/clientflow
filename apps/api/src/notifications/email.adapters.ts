import { Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { config } from '../config';

export interface OutboundEmail {
  id: string;
  to: string;
  toName: string | null;
  subject: string;
  text: string;
  html: string;
  attempt: number;
}

export interface EmailAdapter {
  readonly name: 'preview' | 'smtp';
  /** Resolves with the final status for the message. Throws to trigger a retry. */
  send(message: OutboundEmail): Promise<'previewed' | 'sent'>;
}

/**
 * Default adapter: nothing leaves the machine. Messages are stored and shown
 * in Automations → Outbox. For demonstrating retries, a recipient whose local
 * part contains "+fail" fails its first two attempts (labelled in the UI).
 */
export class PreviewEmailAdapter implements EmailAdapter {
  readonly name = 'preview' as const;
  async send(message: OutboundEmail): Promise<'previewed'> {
    const local = message.to.split('@')[0] ?? '';
    if (local.includes('+fail') && message.attempt <= 2) {
      throw new Error('Simulated delivery failure (demo address containing "+fail")');
    }
    return 'previewed';
  }
}

/** Opt-in SMTP delivery (e.g. Mailpit in Docker Compose). Refuses unexpected domains in demo mode. */
export class SmtpEmailAdapter implements EmailAdapter {
  readonly name = 'smtp' as const;
  private readonly transporter: Transporter;
  private readonly logger = new Logger('SmtpEmailAdapter');

  constructor(url: string) {
    this.transporter = createTransport(url);
  }

  async send(message: OutboundEmail): Promise<'sent'> {
    const domain = message.to.split('@')[1]?.toLowerCase() ?? '';
    if (config().demoMode && !config().emailAllowedDomains.includes(domain)) {
      throw new Error(
        `Recipient domain "${domain}" is not in EMAIL_ALLOWED_DOMAINS (demo mode safety check)`,
      );
    }
    await this.transporter.sendMail({
      from: config().emailFrom,
      to: message.toName ? { name: message.toName, address: message.to } : message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      headers: { 'X-ClientFlow-Message': message.id },
    });
    this.logger.log({ emailId: message.id }, 'Email handed to SMTP');
    return 'sent';
  }
}

export function createEmailAdapter(): EmailAdapter {
  return config().emailProvider === 'smtp' && config().smtpUrl
    ? new SmtpEmailAdapter(config().smtpUrl!)
    : new PreviewEmailAdapter();
}
