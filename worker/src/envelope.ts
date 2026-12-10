/**
 * The envelope the YNAB app parses.
 *
 * `src/lib/email.ts` in the app reads exactly these paths and nothing else:
 *
 *   trigger.event.headers['message-id']      → deduplication key
 *   trigger.event.headers.from.value[0].address → the retailer's address
 *   trigger.event.headers.to.value[0].address   → the FORWARDING person's address
 *   trigger.event.headers.subject            → subject rules, order number
 *   trigger.event.body.html                  → the body the LLM parses
 *   trigger.event.body.text                  → fallback body
 *
 * The app also knows `trigger.event.body.htmlUrl` and `trigger.event.rawUrl`,
 * which exist only because Pipedream truncates bodies at 100,000 characters.
 * Cloudflare hands us the whole message, so they are omitted on purpose.
 *
 * Keeping this shape means the application's code does not change.
 */

export interface EnvelopeAddress {
  address: string;
  name?: string;
}

export interface Envelope {
  trigger: {
    event: {
      headers: {
        'message-id': string;
        from: { value: EnvelopeAddress[] };
        to: { value: EnvelopeAddress[] };
        subject: string;
      };
      body: {
        html: string;
        text: string;
        /**
         * The raw MIME, sent only when neither an HTML nor a text part could
         * be extracted. The app has a MIME parser, so it can read the message
         * itself rather than lose it.
         */
        raw?: string;
      };
    };
  };
}

/**
 * The parts of a parsed email this module needs. Shaped to match
 * `postal-mime`'s `Email`, but narrowed to plain data so the envelope can be
 * built and tested without the parser.
 */
export interface ParsedMessage {
  messageId?: string | undefined;
  from?: { address?: string; name?: string } | undefined;
  to?: Array<{ address?: string; name?: string }> | undefined;
  subject?: string | undefined;
  html?: string | undefined;
  text?: string | undefined;
}

export interface BuildEnvelopeOptions {
  /** The address mail is sent to — `ynab@gsdlabs.dev`. */
  inboundAddress: string;
  /** Used as the message-id when the message carries none. */
  fallbackMessageId: string;
  /** The raw MIME, used only when no body part could be extracted. */
  rawMime?: string | undefined;
}

/**
 * Build the webhook envelope for one received message.
 *
 * The `to` address is the important one. For a Gmail auto-forward the `to`
 * header is the mailbox that received the original message — the forwarding
 * person's address — and that is what tells the app which YNAB account the
 * transaction belongs to. If the only `to` address we can see is our own
 * inbound address, we still send it: the app's sender allow-list then
 * rejects it and emails the operator. That is loud, and loud is the point —
 * the Dec 3–4 outage was silent.
 */
export function buildEnvelope(message: ParsedMessage, options: BuildEnvelopeOptions): Envelope {
  const inbound = options.inboundAddress.trim().toLowerCase();

  const toAddresses = (message.to ?? [])
    .map((entry) => ({
      address: (entry.address ?? '').trim(),
      ...(entry.name ? { name: entry.name } : {}),
    }))
    .filter((entry) => entry.address.length > 0);

  // Prefer an address that is not our own — the forwarding person's.
  const preferred = toAddresses.find((entry) => entry.address.toLowerCase() !== inbound);
  const chosen = preferred ?? toAddresses[0];

  const fromAddress = (message.from?.address ?? '').trim();

  return {
    trigger: {
      event: {
        headers: {
          'message-id': message.messageId?.trim() || options.fallbackMessageId,
          from: {
            value: [
              {
                address: fromAddress,
                ...(message.from?.name ? { name: message.from.name } : {}),
              },
            ],
          },
          to: { value: chosen ? [chosen] : [] },
          subject: message.subject ?? '',
        },
        body: {
          html: message.html ?? '',
          text: message.text ?? '',
          // Only when nothing could be extracted: the app can parse the raw
          // MIME itself, and a message with no body part is better than a
          // message that is not there at all.
          ...(message.html || message.text
            ? {}
            : options.rawMime
              ? { raw: options.rawMime }
              : {}),
        },
      },
    },
  };
}
