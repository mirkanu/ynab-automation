import { NextRequest, NextResponse } from 'next/server';
import { handleForwardingConfirmation } from '@/lib/forwarding-confirmation';

/**
 * The quiet path for Gmail's forwarding confirmation.
 *
 * When Gmail adds a forwarding address it emails the destination to prove the
 * owner controls it, with a six-digit code that has to be pasted back into
 * Gmail's Forwarding and POP/IMAP tab. That message lands on the same inbound
 * address as the order emails, so it needs its own route: it is not an order,
 * it must not be parsed, and it must not raise an "unprocessable order" alert.
 *
 * The Cloudflare Worker that receives mail for the inbound address recognises
 * the confirmation and posts it here instead of to /api/webhook.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const headers = body?.trigger?.event?.headers ?? {};
    const html: string = body?.trigger?.event?.body?.html ?? '';
    const subject: string | null = headers.subject ?? null;
    const sender: string | null = headers?.from?.value?.[0]?.address ?? null;
    const messageId: string =
      typeof headers['message-id'] === 'string' && headers['message-id'].length > 0
        ? headers['message-id']
        : `forwarding-verification-${Date.now()}`;

    const { code } = await handleForwardingConfirmation({
      messageId,
      sender,
      subject,
      html,
    });

    return NextResponse.json(
      { received: true, kind: 'forwarding_verification', code },
      { status: 200 },
    );
  } catch (error) {
    console.error('Forwarding verification route error:', error);
    return NextResponse.json({ received: true }, { status: 200 });
  }
}
