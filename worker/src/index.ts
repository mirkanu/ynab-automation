/**
 * ynab-inbound — a Cloudflare Worker that receives order confirmations for
 * `ynab@gsdlabs.dev` and hands them to the YNAB app.
 *
 * The app's only inbound route is `POST /api/webhook`, which parses a
 * Pipedream-shaped envelope. This Worker produces exactly that envelope, so
 * the application code is untouched by the change of provider.
 *
 * The Worker holds no credential. The app's sender allow-list is the gate:
 * a message from an address that is not a known forwarding mailbox is
 * rejected by the app and reported to the operator.
 */

import PostalMime from 'postal-mime';
import { buildEnvelope, type ParsedMessage } from './envelope';
import { deliver, type Env } from './deliver';
import { isForwardingConfirmation } from './forwarding';

export type { Env };

/**
 * A stable message-id for a message that carries none, so that a repeat of
 * the same message is still deduplicated by the app rather than processed
 * twice. Derived from the message itself, so it is stable across retries.
 */
async function syntheticMessageId(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  const hex = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `<ynab-emailrouting-${hex}@gsdlabs.dev>`;
}

/** `postal-mime` may return an address group; flatten it to plain mailboxes. */
function flattenAddresses(
  addresses: Array<{ address?: string; name?: string } | undefined> | undefined,
): Array<{ address?: string; name?: string }> {
  const out: Array<{ address?: string; name?: string }> = [];
  for (const entry of addresses ?? []) {
    if (!entry) continue;
    const group = (entry as { group?: Array<{ address?: string; name?: string }> }).group;
    if (Array.isArray(group)) {
      out.push(...group);
      continue;
    }
    out.push(entry);
  }
  return out;
}

/** Reduce a parsed message to the plain data the envelope builder needs. */
export function toParsedMessage(parsed: {
  messageId?: string;
  from?: unknown;
  to?: unknown;
  subject?: string;
  html?: string;
  text?: string;
}): ParsedMessage {
  const from = parsed.from as { address?: string; name?: string } | undefined;

  return {
    messageId: parsed.messageId,
    from: from && 'address' in from ? { address: from.address, name: from.name } : undefined,
    to: flattenAddresses(parsed.to as Array<{ address?: string; name?: string }> | undefined),
    subject: parsed.subject,
    html: parsed.html,
    text: parsed.text,
  };
}

export default {
  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    const raw = await new Response(message.raw).text();
    const parsed = await PostalMime.parse(raw);
    const parsedMessage = toParsedMessage(parsed);

    // Gmail's forwarding confirmation is not an order email. It goes to the
    // app's verification route, which records it and tells the operator the
    // code to paste back into Gmail.
    const confirmation = isForwardingConfirmation({
      from: parsedMessage.from?.address ?? null,
      subject: parsedMessage.subject ?? null,
      html: parsedMessage.html ?? null,
      text: parsedMessage.text ?? null,
    });

    const envelope = buildEnvelope(parsedMessage, {
      inboundAddress: env.INBOUND_ADDRESS,
      fallbackMessageId: await syntheticMessageId(raw),
      // A message whose body part could not be extracted is sent as raw MIME
      // rather than as nothing — Gmail's forwarding confirmation arrived
      // that way, and the code in it is what the operator needs.
      rawMime: parsedMessage.html || parsedMessage.text ? undefined : raw,
    });

    const target = confirmation ? env.VERIFICATION_URL : env.APP_WEBHOOK_URL;
    const delivered = await deliver(target, envelope);
    if (!delivered) {
      console.error(
        '[ynab-inbound] message was not delivered',
        envelope.trigger.event.headers['message-id'],
        envelope.trigger.event.headers.subject,
        confirmation ? '(forwarding confirmation)' : '',
      );
    }
  },
} satisfies ExportedHandler<Env>;
