// Gmail's forwarding confirmation.
//
// When a forwarding address is added in Gmail (Forwarding and POP/IMAP), Gmail
// emails the destination address to prove the owner controls it. That message
// carries a six-digit confirmation code, which has to be pasted back into
// Gmail's settings before forwarding starts.
//
// The message arrives at the app's inbound address, so it must never be
// treated as an order email. It has no price, parsing it would cost an LLM
// call for nothing, and it would raise a false "an order email could not be
// processed" alert at the operator — the kind of noise that teaches people
// to ignore alerts.
//
// This module is pure: detection and extraction, no I/O.

import { htmlToPlainText } from '@/lib/html-text';

export interface ForwardingConfirmation {
  /** The six-digit code Gmail asks the operator to paste back. */
  code: string | null;
  /** The confirmation link, when one can be found in the body. */
  link: string | null;
}

/**
 * Senders Gmail uses for forwarding confirmations. A bare domain match would
 * be too broad — mail from google.com also includes Workspace notices, which
 * are not forwarding confirmations.
 */
const FORWARDING_SENDERS = [
  'forwarding-noreply@google.com',
  'noreply-spamd@google.com',
  'noreply-spamd@googlemail.com',
  'forwarding-noreply@googlemail.com',
];

/** Subjects Gmail uses for forwarding confirmations. */
const SUBJECT_PATTERN = /forwarding confirmation/i;

/**
 * Body markers. Deliberately specific: a retailer's order email says "your
 * order confirmation code", and that must not be mistaken for this.
 */
const BODY_PATTERNS = [
  /gmail forwarding confirmation/i,
  /forwarding-noreply@google\.com/i,
  /confirm(?:ing)? (?:that )?you (?:want to |are going to |'re )?forward/i,
  /to confirm (?:that )?you want to forward/i,
];

export interface ConfirmationCandidate {
  from?: string | null;
  subject?: string | null;
  /** Plain text or HTML body. */
  body?: string | null;
}

function normaliseAddress(address: string | null | undefined): string {
  return (address ?? '').trim().toLowerCase();
}

/**
 * Is this message Gmail's forwarding confirmation?
 *
 * @param candidate - the sender, subject and body of the message
 */
export function isForwardingConfirmation(candidate: ConfirmationCandidate): boolean {
  const from = normaliseAddress(candidate.from);
  const subject = candidate.subject ?? '';
  const body = candidate.body ?? '';

  if (from && FORWARDING_SENDERS.includes(from)) return true;
  if (SUBJECT_PATTERN.test(subject)) return true;
  return BODY_PATTERNS.some((pattern) => pattern.test(body));
}

/**
 * Pull the confirmation code and link out of the message body.
 *
 * Gmail puts the code next to the words "Confirmation code", so that is
 * matched first; a bare six-digit number is the fallback, and only when the
 * body looks like a confirmation at all.
 */
export function extractForwardingConfirmation(html: string): ForwardingConfirmation {
  if (!html) return { code: null, link: null };

  const text = htmlToPlainText(html);

  const labelled = text.match(/confirmation\s*code\D{0,24}(\d{6})/i);
  const bare = labelled ? undefined : text.match(/(?<!\d)(\d{6})(?!\d)/);
  const code = labelled?.[1] ?? bare?.[1] ?? null;

  // The confirmation link is a Google URL. A support or footer link is not
  // it, so the ones that mention confirming come first.
  const urls = html.match(/https:\/\/[^\s"'<>)]+/gi) ?? [];
  const googleUrls = urls.filter((url) => /google\.com/i.test(url));
  const link =
    googleUrls.find((url) => /confirm|forward|verif/i.test(url)) ??
    googleUrls.find((url) => /mail\/u\/0/i.test(url)) ??
    null;

  return { code, link };
}
