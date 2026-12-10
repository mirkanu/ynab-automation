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

/**
 * Tags become spaces rather than nothing: inline markup can split a phrase
 * ("you <b>want</b> to forward"), and removing the tag without a space
 * would turn it into "youwant".
 */
function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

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
  return BODY_PATTERNS.some((pattern) => pattern.test(stripTags(body)));
}

/**
 * Pull the confirmation code and link out of the message body.
 *
 * The body may be HTML or plain text — Gmail's forwarding confirmation
 * arrived as text only — so the text is derived from whichever is there.
 *
 * Gmail's wording puts the code a little way after the words "confirmation
 * code" ("...paste the following confirmation code into the verification
 * box in Gmail's Forwarding and POP/IMAP settings: 314159"), so the search
 * window is wide. A bare six-digit number is the fallback, and only when
 * the body mentions a confirmation at all — a retailer's order number is
 * seven digits and must never be mistaken for a code.
 */
export function extractForwardingConfirmation(body: string): ForwardingConfirmation {
  if (!body) return { code: null, link: null };

  const text = body.includes('<') ? htmlToPlainText(body) : body;
  const code = extractCode(text);

  // The confirmation link is a Google URL. A support or footer link is not
  // it, so the ones that mention confirming come first.
  const urls = body.match(/https:\/\/[^\s"'<>)]+/gi) ?? [];
  const googleUrls = urls.filter((url) => /google\.com/i.test(url));
  const link =
    googleUrls.find((url) => /confirm|forward|verif/i.test(url)) ??
    googleUrls.find((url) => /mail\/u\/0/i.test(url)) ??
    null;

  return { code, link };
}

/**
 * The six-digit confirmation code, if the text carries one.
 */
function extractCode(text: string): string | null {
  // The digit run must be exactly six digits: an order number is seven, and
  // a slice of one would be a code nobody can paste.
  const labelled = text.match(/confirmation\s*code\D{0,160}?(?<!\d)(\d{6})(?!\d)/i);
  if (labelled) return labelled[1];

  // No "confirmation code" wording: only look for a bare six-digit number
  // when the message is about a confirmation in the first place.
  if (!/confirm/i.test(text)) return null;
  const bare = text.match(/(?<!\d)(\d{6})(?!\d)/);
  return bare?.[1] ?? null;
}
