// The shared handling of Gmail's forwarding confirmation.
//
// Used by two callers: the dedicated route the Cloudflare Worker posts to,
// and the order webhook, which checks for a confirmation as a safety net in
// case a confirmation is ever delivered to the order path by mistake.

import { writeActivityLog } from '@/lib/activity-log';
import { sendErrorNotification } from '@/lib/notify';
import { loadConfig } from '@/lib/config';
import { extractForwardingConfirmation } from '@/lib/forwarding-verification';

export interface ForwardingConfirmationInput {
  messageId: string;
  sender?: string | null;
  subject?: string | null;
  html: string;
}

export interface ForwardingConfirmationResult {
  code: string | null;
  link: string | null;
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
  const { code, link } = extractForwardingConfirmation(input.html);

  await writeActivityLog({
    messageId: input.messageId,
    status: 'forwarding_verification',
    sender: input.sender ?? undefined,
    subject: input.subject ?? undefined,
    rawBody: input.html || undefined,
    parseResult: {
      confirmationCode: code,
      confirmationLink: link,
    },
  });

  const config = loadConfig();
  await sendErrorNotification({
    to: config.adminEmail,
    subject: 'YNAB automation: Gmail forwarding verification needed',
    body:
      `Gmail is confirming a forwarding address for this app. It will not start forwarding order emails until the confirmation is given.\n\n` +
      (code ? `Confirmation code: ${code}\n\n` : '') +
      'Where to put it: Gmail → Settings → See all settings → Forwarding and POP/IMAP → "Add a forwarding address" → ' +
      'paste ynab@gsdlabs.dev, then paste the code into the verification box Gmail shows.\n\n' +
      (link ? `Or open the confirmation link: ${link}\n\n` : '') +
      `Message ID: ${input.messageId}\n\n` +
      `View in log: ${process.env.YNAB_APP_URL ?? ''}/logs`,
  });

  return { code, link };
}
