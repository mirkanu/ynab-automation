/**
 * Recognising Gmail's forwarding confirmation.
 *
 * When Gmail adds a forwarding address it emails the destination address to
 * prove the owner controls it. That message carries a six-digit code which
 * has to be pasted back into Gmail's settings before forwarding starts, and
 * it arrives on the same inbound address as the order emails.
 *
 * The Worker has to tell the two apart, because they go to different places:
 * an order to the app's webhook, a confirmation to the app's verification
 * route. The app repeats the check as a safety net — this copy is the
 * decision, that one is the backstop.
 *
 * The markers are deliberately specific. A retailer's order email says "your
 * order confirmation code", and that must not be mistaken for this; mail from
 * google.com in general is not a forwarding confirmation either.
 */

export interface ConfirmationCandidate {
  from?: string | null;
  subject?: string | null;
  html?: string | null;
  text?: string | null;
  /** Plain text or HTML body — whichever the caller has. */
  body?: string | null;
}

/** Senders Gmail uses for forwarding confirmations. */
const FORWARDING_SENDERS = [
  'forwarding-noreply@google.com',
  'noreply-spamd@google.com',
  'noreply-spamd@googlemail.com',
  'forwarding-noreply@googlemail.com',
];

const SUBJECT_PATTERN = /forwarding confirmation/i;

const BODY_PATTERNS = [
  /gmail forwarding confirmation/i,
  /forwarding-noreply@google\.com/i,
  /confirm(?:ing)? (?:that )?you (?:want to |are going to |'re )?forward/i,
  /to confirm (?:that )?you want to forward/i,
];

/**
 * Tags become spaces rather than nothing: inline markup can split a phrase
 * ("you <b>want</b> to forward") and removing the tag without a space would
 * turn it into "youwant".
 */
function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

export function isForwardingConfirmation(candidate: ConfirmationCandidate): boolean {
  const from = (candidate.from ?? '').trim().toLowerCase();
  if (from && FORWARDING_SENDERS.includes(from)) return true;

  if (SUBJECT_PATTERN.test(candidate.subject ?? '')) return true;

  const body = `${candidate.body ?? ''}\n${candidate.text ?? ''}\n${stripTags(candidate.html ?? '')}`;
  return BODY_PATTERNS.some((pattern) => pattern.test(body));
}
