// Email parsing utilities for Pipedream webhook payloads.
// All functions are pure — no side effects, no DB calls.
// Field paths derived from .planning/phases/02-email-inflow/PAYLOAD.md

import { simpleParser } from 'mailparser';

export interface PipedreamPayload {
  trigger?: {
    event?: {
      headers?: {
        from?: {
          value?: Array<{ address?: string; name?: string }>;
          text?: string;
        };
        'message-id'?: string;
        subject?: string;
        to?: {
          value?: Array<{ address?: string; name?: string }>;
          text?: string;
        };
        date?: string;
        references?: string;
        'return-path'?: Array<{ value?: Array<{ address?: string }>; text?: string }>;
        [key: string]: unknown;
      };
      body?: {
        html?: string;
        htmlUrl?: string;
      };
      rawUrl?: string;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * Extracts the Message-ID from a Pipedream payload.
 * Path: trigger.event.headers["message-id"]
 * Returns the message ID string, or null if absent/malformed.
 */
export function extractMessageId(payload: unknown): string | null {
  try {
    const p = payload as PipedreamPayload;
    const messageId = p?.trigger?.event?.headers?.['message-id'];
    if (typeof messageId === 'string' && messageId.length > 0) {
      return messageId;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Extracts the original sender (the person who forwarded the email to Pipedream).
 * This is the forwarding user who forwarded the email, not the original retailer sender.
 * Path: trigger.event.headers.from.value[0].address
 * Falls back to trigger.event.headers.from.text if value array is absent.
 * Returns the email address string, or null if not found.
 */
export function extractOriginalSender(payload: unknown): string | null {
  try {
    const p = payload as PipedreamPayload;
    const fromHeader = p?.trigger?.event?.headers?.from;
    if (!fromHeader) return null;

    // Prefer structured value array (most reliable)
    const address = fromHeader.value?.[0]?.address;
    if (typeof address === 'string' && address.length > 0) {
      return address;
    }

    // Fall back to text form
    const text = fromHeader.text;
    if (typeof text === 'string' && text.length > 0) {
      return text.trim();
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Extracts the original recipient (the Gmail address that received the email before auto-forwarding).
 * For Gmail auto-forwarding, this identifies which user's Gmail account forwarded the email.
 * Path: trigger.event.headers.to.value[0].address
 * Falls back to trigger.event.headers.to.text if value array is absent.
 * Returns the email address string, or null if not found.
 */
export function extractOriginalRecipient(payload: unknown): string | null {
  try {
    const p = payload as PipedreamPayload;
    const toHeader = p?.trigger?.event?.headers?.to;
    if (!toHeader) return null;

    // Prefer structured value array (most reliable)
    const address = toHeader.value?.[0]?.address;
    if (typeof address === 'string' && address.length > 0) {
      return address;
    }

    // Fall back to text form
    const text = toHeader.text;
    if (typeof text === 'string' && text.length > 0) {
      return text.trim();
    }

    return null;
  } catch {
    return null;
  }
}

// Signature line patterns that should be ignored when extracting a category hint
const SIGNATURE_LINE_PATTERNS = [
  /^--\s*$/,                                  // standard email sig delimiter
  /^(kind|best|warm|with|many)\s+regards/i,   // "Kind regards, ..."
  /^thanks,?$/i,                              // "Thanks" or "Thanks,"
  /^sent from /i,                             // "Sent from my iPhone"
];

/**
 * Extracts a user-typed category hint from the top of a forwarded email body.
 *
 * Looks for text the user typed BEFORE the forwarded email blockquote.
 * Skips auto-inserted Gmail signatures and common signature line patterns.
 * Returns the first non-empty, non-signature line, trimmed — or null if none.
 *
 * @param html - The full HTML body of the email
 * @returns The category hint string, or null if no hint was found
 */
export function extractCategoryHint(html: string): string | null {
  if (!html) return null;

  // 1. Strip Gmail signature blocks (inserted before the blockquote by Gmail)
  const withoutSig = html.replace(
    /<div[^>]+class="gmail_signature"[^>]*>[\s\S]*?<\/div>/gi,
    '',
  );

  // 2. Take only the content before the first <blockquote (the forwarded email)
  const blockquoteIdx = withoutSig.indexOf('<blockquote');
  const preQuote = blockquoteIdx >= 0 ? withoutSig.slice(0, blockquoteIdx) : withoutSig;

  // 3. Convert block-level elements to newlines, then strip remaining tags
  const plainText = preQuote
    .replace(/<\/?(p|div|br|li|tr|h[1-6])[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n');

  // 4. Walk lines; skip blank lines; stop at signature patterns; return first real line
  const lines = plainText.split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (SIGNATURE_LINE_PATTERNS.some((p) => p.test(line))) return null;
    return line;
  }

  return null;
}

/**
 * Extracts an Amazon order number (format NNN-NNNNNNN-NNNNNNN) from the raw HTML body.
 *
 * Scans the whole raw string — does NOT strip HTML tags first and does NOT anchor to
 * an "Order #" label. Some Amazon emails insert a hidden U+202B RTL-embedding character
 * between "#" and the digits, which breaks label-anchored regexes; a bare body-wide scan
 * sidesteps that entirely. Also matches order numbers embedded in tracking URL query params
 * (e.g. `?orderID=204-6619432-1614766`) via the same code path.
 *
 * @param html - The full HTML body of the email (or any raw string)
 * @returns The first matched order number, or null if none found
 */
export function extractOrderNumber(html: string): string | null {
  try {
    if (!html) return null;
    const match = html.match(/\d{3}-\d{7}-\d{7}/);
    return match?.[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Subject prefixes (lowercase) that indicate a pure delivery-status update with no price
 * shown anywhere in the email — e.g. "Out for delivery:", not a purchase confirmation.
 *
 * This is intentionally a maintainable allow-list, not a general classifier. Future non-priced
 * subjects (e.g. new Amazon wording) should be added here — no changes needed elsewhere in the
 * codebase to support them.
 */
export const NON_PRICED_TRACKING_SUBJECT_PREFIXES: string[] = [
  'out for delivery:',
  'delivered:',
  'arriving today:',
  'arriving tomorrow:',
];

/**
 * Sender addresses (lowercase) known to send BOTH priced (dispatch/order confirmation) and
 * non-priced (delivery-status) emails through the same address. Scoping the subject-prefix
 * check to this list prevents an unrelated sender's similarly-worded subject line from being
 * misclassified as a non-priced tracking update.
 */
export const TRACKING_ONLY_SENDERS: string[] = [
  'shipment-tracking@amazon.co.uk',
];

/**
 * The kinds of Amazon email the app sees.
 *
 * - `order_confirmation` — "Ordered: '...'", the one Amazon email that carries an
 *   order total. It is the only Amazon email allowed to supply an amount.
 * - `shipment_notice` — "Dispatched:", "Out for delivery:", "Delivered:". These report
 *   the status of a parcel. They show a single line price, or nothing, and never an
 *   order total; a Subscribe & Save delivery is a bundle, so the line price is a
 *   fraction of what the card is charged.
 * - `subscription_notice` — "Reminder about your upcoming Subscribe & Save delivery and
 *   charge", "Your new subscription". These announce a delivery and its price BEFORE the
 *   charge is made.
 */
export type AmazonEmailClass =
  | 'order_confirmation'
  | 'shipment_notice'
  | 'subscription_notice';

/** Senders that send Amazon order confirmations ("Ordered: ..."). */
export const AMAZON_ORDER_CONFIRMATION_SENDERS: string[] = [
  'auto-confirm@amazon.co.uk',
];

/** Senders that send Amazon shipment-status notices. */
export const AMAZON_SHIPMENT_SENDERS: string[] = [
  'shipment-tracking@amazon.co.uk',
  'order-update@amazon.co.uk',
];

/** Senders that send Amazon Subscribe & Save notices (pre-charge, notification only). */
export const AMAZON_SUBSCRIPTION_SENDERS: string[] = [
  'no-reply@amazon.co.uk',
];

/** Subject prefixes (lowercase) that mark an Amazon order confirmation. */
export const AMAZON_ORDER_CONFIRMATION_SUBJECT_PREFIXES: string[] = [
  'ordered:',
];

/**
 * Subject prefixes (lowercase) that mark an Amazon shipment-status notice.
 *
 * "Dispatched:" is here because the price it shows is the price of one item in a
 * delivery that may hold several, not the order total.
 */
export const AMAZON_SHIPMENT_SUBJECT_PREFIXES: string[] = [
  'dispatched:',
  'out for delivery:',
  'delivered:',
  'arriving today:',
  'arriving tomorrow:',
];

/**
 * Strips the prefixes a mail client adds when a person forwards a message.
 *
 * A manually forwarded Amazon email arrives with "Fwd: Dispatched: ..." — the original
 * subject is still there, but a prefix comparison against it fails. The forwarding
 * prefix is not part of what Amazon wrote, so it comes off before anything is matched
 * against the subject.
 */
export function normaliseForwardedSubject(subject: string): string {
  let normalised = subject.trim();
  // A forwarded message can carry several prefixes ("Fwd: Re: ..."), so strip them
  // until the subject stops changing.
  for (;;) {
    const match = normalised.match(/^(?:fwd|fw|re)\s*:\s*/i);
    if (!match) break;
    normalised = normalised.slice(match[0].length).trim();
  }
  return normalised;
}

/**
 * Whether an email was sent by Amazon.
 *
 * The sender of a forwarded Amazon email is still Amazon: Gmail keeps the
 * original `From:` when it forwards a message, and the inbound Worker reads
 * that same header. So the address is enough to tell an Amazon email from any
 * other one, without reading the body.
 *
 * @param senderEmail - The original sender's email address, or null
 */
export function isAmazonSender(senderEmail: string | null): boolean {
  try {
    if (!senderEmail) return false;
    return /@amazon\.[a-z.]+/i.test(senderEmail.trim());
  } catch {
    return false;
  }
}

/**
 * Classifies an Amazon email by the sender that sent it and the subject it carries.
 *
 * This runs before the model is called. Only an order confirmation may supply an
 * amount; the other two classes carry prices but no order, and writing a transaction
 * from them puts a wrong number into the budget.
 *
 * @param subject - The email subject line, or null
 * @param senderEmail - The original sender's email address, or null
 * @returns The class of the email, or null when it is not an Amazon email this table
 *          knows about (in which case the amount rules decide what happens)
 */
export function classifyAmazonEmail(
  subject: string | null,
  senderEmail: string | null,
): AmazonEmailClass | null {
  try {
    if (!subject || !senderEmail) return null;
    const senderLower = senderEmail.trim().toLowerCase();
    const subjectLower = normaliseForwardedSubject(subject).toLowerCase();

    if (AMAZON_SUBSCRIPTION_SENDERS.includes(senderLower)) {
      return 'subscription_notice';
    }

    if (AMAZON_ORDER_CONFIRMATION_SENDERS.includes(senderLower)) {
      return AMAZON_ORDER_CONFIRMATION_SUBJECT_PREFIXES.some((prefix) =>
        subjectLower.startsWith(prefix),
      )
        ? 'order_confirmation'
        : null;
    }

    if (AMAZON_SHIPMENT_SENDERS.includes(senderLower)) {
      return AMAZON_SHIPMENT_SUBJECT_PREFIXES.some((prefix) =>
        subjectLower.startsWith(prefix),
      )
        ? 'shipment_notice'
        : null;
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Determines whether an email subject/sender combination represents a non-priced delivery-status
 * tracking update (e.g. "Out for delivery:") that should be skipped before Claude parsing —
 * these emails contain no price to extract by design.
 *
 * Deliberately does NOT match "Dispatched:" subjects — those are genuine order confirmations
 * that still need Claude parsing and the existing order-number dedup flow.
 *
 * @param subject - The email subject line, or null
 * @param senderEmail - The sender's email address, or null
 * @returns true if this is a non-priced tracking update from a tracking-type sender
 */
export function isNonPricedTrackingSubject(subject: string | null, senderEmail: string | null): boolean {
  try {
    if (!subject || !senderEmail) return false;
    const senderLower = senderEmail.toLowerCase();
    if (!TRACKING_ONLY_SENDERS.includes(senderLower)) return false;
    const subjectLower = subject.trim().toLowerCase();
    return NON_PRICED_TRACKING_SUBJECT_PREFIXES.some((prefix) => subjectLower.startsWith(prefix));
  } catch {
    return false;
  }
}

// Amazon domain patterns to match against body HTML
const AMAZON_DOMAIN_PATTERNS = [
  /@amazon\.co\.uk/i,
  /@amazon\.com/i,
  /@amazon\.de/i,
  /@amazon\.fr/i,
  /@amazon\.it/i,
  /@amazon\.es/i,
  /@amazon\.co\.jp/i,
  /@amazon\.ca/i,
  /@amazon\.com\.au/i,
];

/**
 * Determines if an email in the Pipedream payload originated from Amazon.
 * Since the email is forwarded, the original Amazon sender appears only in
 * the body HTML (inside a blockquote), not in the top-level `from` header.
 * Scans trigger.event.body.html for known Amazon email domain patterns.
 * Returns true if an Amazon sender is detected, false otherwise.
 */
/**
 * Parses a raw MIME email (as fetched from Pipedream's rawUrl, an S3 link to the
 * full untruncated raw email) and extracts the HTML body, falling back to the
 * plain-text body if no HTML part exists.
 *
 * Second-tier fallback for when the inline `body.html` field is truncated at
 * Pipedream's ~100,000-char boundary AND the primary htmlUrl fallback is missing
 * or failed. Never throws — returns null on any parse failure so callers can
 * fall back to whatever content they already have.
 *
 * @param raw - The full raw MIME email text
 * @returns The parsed HTML (or plain text) body, or null on failure/empty input
 */
export async function extractHtmlFromRawMime(raw: string): Promise<string | null> {
  try {
    if (!raw) return null;
    const parsed = await simpleParser(raw);
    if (typeof parsed.html === 'string' && parsed.html.length > 0) {
      return parsed.html;
    }
    if (typeof parsed.text === 'string' && parsed.text.length > 0) {
      return parsed.text;
    }
    return null;
  } catch {
    return null;
  }
}

export function isFromAmazon(payload: unknown): boolean {
  try {
    const p = payload as PipedreamPayload;
    const html = p?.trigger?.event?.body?.html;
    if (typeof html !== 'string' || html.length === 0) {
      return false;
    }

    return AMAZON_DOMAIN_PATTERNS.some((pattern) => pattern.test(html));
  } catch {
    return false;
  }
}
