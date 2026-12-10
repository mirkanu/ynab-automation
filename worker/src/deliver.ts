/**
 * Delivery of a received message to the YNAB app's webhook.
 *
 * Cloudflare Email Routing does not queue: if this Worker cannot deliver, the
 * message is gone. So delivery is retried, and every failure is logged with
 * the message-id of the message that could not be delivered.
 */

import type { Envelope } from './envelope';

export interface Env {
  /** The app's webhook — `https://ynab.gsdlabs.dev/api/webhook`. */
  APP_WEBHOOK_URL: string;
  /** Where Gmail's forwarding confirmation goes — not an order email. */
  VERIFICATION_URL: string;
  /** The address mail is sent to — `ynab@gsdlabs.dev`. */
  INBOUND_ADDRESS: string;
}

/** Delays before each attempt, in milliseconds. */
export const DELIVERY_DELAYS_MS = [0, 2_000, 8_000];

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface DeliverOptions {
  delaysMs?: number[];
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
}

/**
 * POST the envelope to the app, retrying on failure.
 *
 * @returns true when the app accepted the message.
 */
export async function deliver(
  url: string,
  envelope: Envelope,
  options: DeliverOptions = {},
): Promise<boolean> {
  const delays = options.delaysMs ?? DELIVERY_DELAYS_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleepImpl = options.sleepImpl ?? sleep;
  const messageId = envelope.trigger.event.headers['message-id'];

  for (let attempt = 0; attempt < delays.length; attempt++) {
    const delay = delays[attempt] ?? 0;
    if (delay > 0) await sleepImpl(delay);

    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(envelope),
      });

      if (response.ok) {
        return true;
      }

      console.error(
        `[ynab-inbound] delivery attempt ${attempt + 1}/${delays.length} failed: HTTP ${response.status}`,
        messageId,
      );
    } catch (error) {
      console.error(
        `[ynab-inbound] delivery attempt ${attempt + 1}/${delays.length} threw`,
        messageId,
        error,
      );
    }
  }

  console.error(`[ynab-inbound] giving up on message`, messageId);
  return false;
}
