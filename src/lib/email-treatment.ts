// What the app should do with an email, before anything is parsed from it.
//
// WHY THIS EXISTS
// ---------------
// An Amazon shipment notice ("Dispatched:", "Out for delivery:") shows the price
// of one item in a delivery that may hold several, and never an order total. A
// Subscribe & Save notice announces a delivery and its price BEFORE the charge
// is made. Neither is an order: writing a transaction from one puts a number in
// the budget that was never charged.
//
// The decision lives here so that every path that handles an email makes the
// same one — the inbound webhook and the replay tool alike.

import { classifyAmazonEmail, isAmazonSender } from '@/lib/email';
import { htmlToPlainText } from '@/lib/html-text';
import { extractOrderTotal } from '@/lib/order-amount';

/** Why an email was not treated as an order. */
export type SkipReason = 'shipment_notice' | 'subscription_notice' | 'no_total';

/** The log status an email that is not an order is recorded under. */
export type SkipStatus = 'no_price_expected' | 'subscription_notice';

export interface EmailTreatment {
  /** Why the email is not an order, or null when it is one. */
  skip: SkipReason | null;
  /** The log status for a skipped email. */
  status: SkipStatus;
}

/**
 * Decides whether an email is an order.
 *
 * @param subject - The email subject, or null
 * @param senderEmail - The original sender's address, or null
 * @param html - The body the app is about to read
 * @param bodyTruncated - True when the body is a cut-off copy that does not
 *        contain the pricing section, which is not the same as an email that
 *        states no total
 */
export function treatEmail(params: {
  subject: string | null;
  senderEmail: string | null;
  html: string;
  bodyTruncated: boolean;
}): EmailTreatment {
  const { subject, senderEmail, html, bodyTruncated } = params;

  const amazonClass = classifyAmazonEmail(subject, senderEmail);

  if (amazonClass === 'shipment_notice') {
    return { skip: 'shipment_notice', status: 'no_price_expected' };
  }

  if (amazonClass === 'subscription_notice') {
    return { skip: 'subscription_notice', status: 'subscription_notice' };
  }

  // The catch-all for Amazon wording the table has never seen: an email the app
  // cannot read a total from is an email whose amount would be a guess. A body
  // that was cut short is exempt — that email does state a total, the copy of
  // it here does not.
  if (isAmazonSender(senderEmail) && !bodyTruncated) {
    if (extractOrderTotal(htmlToPlainText(html)) === null) {
      return { skip: 'no_total', status: 'no_price_expected' };
    }
  }

  return { skip: null, status: 'no_price_expected' };
}
