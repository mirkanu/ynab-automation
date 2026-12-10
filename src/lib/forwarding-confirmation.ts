// The shared handling of Gmail's forwarding confirmation.
//
// Used by two callers: the dedicated route the Cloudflare Worker posts to,
// and the order webhook, which checks for a confirmation as a safety net in
// case a confirmation is ever delivered to the order path by mistake.

import { writeActivityLog } from '@/lib/activity-log';
import { sendErrorNotification } from '@/lib/notify';
import { loadConfig } from '@/lib/config';
import {
  extractForwardingConfirmation,
  isForwardingConfirmation,
} from '@/lib/forwarding-verification';
import { htmlToPlainText } from '@/lib/html-text';

export interface ForwardingConfirmationInput {
  messageId: string;
  sender?: string | null;
  subject?: string | null;
  /** The message body — HTML or plain text. */
  body: string;
  /** The body as it arrived, for the record. */
  raw?: string | null;
}

export interface ForwardingConfirmationResult {
  code: string | null;
  link: string | null;
}

/**
 * A readable excerpt of the message, for the notification.
 *
 * The point of the notification is to hand the operator the code. If the
 * code cannot be read out of the message, the operator still needs to see
 * the message itself — this is what they read it from.
 */
function excerpt(body: string, limit = 1200): string {
  const text = body.includes('<') ? htmlToPlainText(body) : body;
  const trimmed = text.replace(/\n{3,}/g, '\n\n').trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}\n…` : trimmed;
}

/**
 * Record a forwarding confirmation and tell the operator what to do with it.
 *
 * The code is what Gmail asks to be pasted back into the Forwarding and
 * POP/IMAP tab, so the notification carries it and says where to put it.
 */
export async function handleForwardingConfirmation(
  input: ForwardingConfirmationInput,
): Promise<ForwardingConfirmationResult> {
  const { code, link } = extractForwardingConfirmation(input.body);

  await writeActivityLog({
    messageId: input.messageId,
    status: 'forwarding_verification',
    sender: input.sender ?? undefined,
    subject: input.subject ?? undefined,
    rawBody: input.raw || input.body || undefined,
    parseResult: {
      confirmationCode: code,
      confirmationLink: link,
    },
  });

  const config = loadConfig();
  const appUrl = process.env.YNAB_APP_URL ?? process.env.APP_URL ?? '';

  await sendErrorNotification({
    to: config.adminEmail,
    subject: 'YNAB automation: Gmail forwarding verification needed',
    body:
      `Gmail is confirming a forwarding address for this app. It will not start forwarding order emails until the confirmation is given.\n\n` +
      (code ? `Confirmation code: ${code}\n\n` : 'Confirmation code: not found in the message — the message itself is below.\n\n') +
      'Where to put it: Gmail → Settings → See all settings → Forwarding and POP/IMAP → "Add a forwarding address" → ' +
      'paste ynab@gsdlabs.dev, then paste the code into the verification box Gmail shows.\n\n' +
      (link ? `Or open the confirmation link: ${link}\n\n` : '') +
      `Message ID: ${input.messageId}\n\n` +
      (input.body ? `----- The message Gmail sent -----\n\n${excerpt(input.body)}\n\n` : '') +
      `View in log: ${appUrl}/logs`,
  });

  return { code, link };
}

export { isForwardingConfirmation };
