import { describe, expect, it, vi } from 'vitest';
import PostalMime from 'postal-mime';
import { buildEnvelope, type ParsedMessage } from './envelope';
import { deliver } from './deliver';
import { toParsedMessage } from './index';
import { isForwardingConfirmation } from './forwarding';
import worker from './index';

const OPTIONS = { inboundAddress: 'ynab@gsdlabs.dev', fallbackMessageId: '<fallback@gsdlabs.dev>' };

describe('buildEnvelope', () => {
  it('produces exactly the fields the app reads, and nothing else', () => {
    const message: ParsedMessage = {
      messageId: '<abc123@amazon.co.uk>',
      from: { address: 'auto-confirm@amazon.co.uk', name: 'Amazon' },
      to: [{ address: 'manuelkuhs@gmail.com', name: 'Manuel' }],
      subject: "Ordered: 'PAVOI 14K Yellow Gold'",
      html: '<html><body>Total £43.73</body></html>',
      text: 'Total £43.73',
    };

    const envelope = buildEnvelope(message, OPTIONS);

    expect(envelope).toEqual({
      trigger: {
        event: {
          headers: {
            'message-id': '<abc123@amazon.co.uk>',
            from: { value: [{ address: 'auto-confirm@amazon.co.uk', name: 'Amazon' }] },
            to: { value: [{ address: 'manuelkuhs@gmail.com', name: 'Manuel' }] },
            subject: "Ordered: 'PAVOI 14K Yellow Gold'",
          },
          body: {
            html: '<html><body>Total £43.73</body></html>',
            text: 'Total £43.73',
          },
        },
      },
    });

    // The Pipedream truncation fallbacks are deliberately absent.
    expect(Object.keys(envelope.trigger.event.body)).toEqual(['html', 'text']);
    expect(Object.keys(envelope.trigger.event.headers)).toEqual([
      'message-id',
      'from',
      'to',
      'subject',
    ]);
  });

  it('prefers the forwarding address over our own inbound address', () => {
    const envelope = buildEnvelope(
      {
        messageId: '<x@y>',
        from: { address: 'auto-confirm@amazon.co.uk' },
        to: [
          { address: 'YNAB@GSDLABS.DEV' },
          { address: 'kuhs.emilykate@gmail.com' },
        ],
        subject: 'Ordered',
        html: '<p>x</p>',
      },
      OPTIONS,
    );

    expect(envelope.trigger.event.headers.to.value).toEqual([
      { address: 'kuhs.emilykate@gmail.com' },
    ]);
  });

  it('still sends our own address when it is the only one — so the app rejects it loudly', () => {
    const envelope = buildEnvelope(
      {
        messageId: '<x@y>',
        from: { address: 'auto-confirm@amazon.co.uk' },
        to: [{ address: 'ynab@gsdlabs.dev' }],
        subject: 'Ordered',
        html: '<p>x</p>',
      },
      OPTIONS,
    );

    expect(envelope.trigger.event.headers.to.value).toEqual([
      { address: 'ynab@gsdlabs.dev' },
    ]);
  });

  it('falls back to a synthetic message-id when the message carries none', () => {
    const envelope = buildEnvelope(
      { from: { address: 'auto-confirm@amazon.co.uk' }, subject: 'Ordered' },
      OPTIONS,
    );

    expect(envelope.trigger.event.headers['message-id']).toBe('<fallback@gsdlabs.dev>');
  });

  it('copes with a message that has no addresses at all', () => {
    const envelope = buildEnvelope({ subject: 'Ordered' }, OPTIONS);

    expect(envelope.trigger.event.headers.from.value).toEqual([{ address: '' }]);
    expect(envelope.trigger.event.headers.to.value).toEqual([]);
    expect(envelope.trigger.event.body).toEqual({ html: '', text: '' });
  });
});

describe('delivery', () => {
  const envelope = buildEnvelope(
    {
      messageId: '<retry-me@amazon.co.uk>',
      from: { address: 'auto-confirm@amazon.co.uk' },
      to: [{ address: 'manuelkuhs@gmail.com' }],
      subject: 'Ordered',
      html: '<p>x</p>',
    },
    OPTIONS,
  );

  it('retries until the app accepts the message', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      return new Response(calls < 3 ? 'nope' : 'ok', { status: calls < 3 ? 500 : 200 });
    };

    const delivered = await deliver('https://example.test/api/webhook', envelope, {
      delaysMs: [0, 0, 0],
      fetchImpl: fetchImpl as never,
      sleepImpl: async () => {},
    });

    expect(delivered).toBe(true);
    expect(calls).toBe(3);
  });

  it('gives up after the last attempt and reports failure', async () => {
    const fetchImpl = async () => new Response('nope', { status: 500 });

    const delivered = await deliver('https://example.test/api/webhook', envelope, {
      delaysMs: [0, 0],
      fetchImpl: fetchImpl as never,
      sleepImpl: async () => {},
    });

    expect(delivered).toBe(false);
  });

  it('posts the envelope as JSON', async () => {
    let seen: { url?: string; init?: RequestInit } | undefined;
    const fetchImpl = async (url: string, init?: RequestInit) => {
      seen = { url, init };
      return new Response('ok', { status: 200 });
    };

    await deliver('https://example.test/api/webhook', envelope, {
      delaysMs: [0],
      fetchImpl: fetchImpl as never,
      sleepImpl: async () => {},
    });

    expect(seen?.url).toBe('https://example.test/api/webhook');
    expect(seen?.init?.method).toBe('POST');
    expect(JSON.parse(String(seen?.init?.body))).toEqual(envelope);
  });
});

describe('a real forwarded email', () => {
  it('is parsed and delivered with the forwarding address intact', async () => {
    const raw = [
      'From: auto-confirm@amazon.co.uk',
      'To: manuelkuhs@gmail.com',
      'Subject: Ordered: PAVOI 14K Yellow Gold',
      'Message-ID: <111222333@eu-west-1.amazonses.com>',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset="UTF-8"',
      '',
      '<html><body><p>Total £43.73</p></body></html>',
    ].join('\r\n');

    const parsed = await PostalMime.parse(raw);
    const envelope = buildEnvelope(toParsedMessage(parsed), OPTIONS);

    expect(envelope.trigger.event.headers['message-id']).toBe(
      '<111222333@eu-west-1.amazonses.com>',
    );
    expect(envelope.trigger.event.headers.from.value[0].address).toBe(
      'auto-confirm@amazon.co.uk',
    );
    expect(envelope.trigger.event.headers.to.value[0].address).toBe('manuelkuhs@gmail.com');
    expect(envelope.trigger.event.headers.subject).toBe('Ordered: PAVOI 14K Yellow Gold');
    expect(envelope.trigger.event.body.html).toContain('Total £43.73');
  });
});

describe('the email handler', () => {
  /**
   * What Gmail's auto-forward actually delivers: the retailer's From, the
   * original recipient's To, and the forwarding destination added on top.
   * The app resolves the forwarding person from that To header — which is
   * what tells it which YNAB account the transaction belongs to.
   */
  const gmailForward = [
    'Return-Path: <bounce-6f6d1c2e@mail.amazonses.com>',
    'From: auto-confirm@amazon.co.uk',
    'To: manuelkuhs@gmail.com',
    'Subject: Ordered: PAVOI 14K Yellow Gold',
    'Message-ID: <444555666@eu-west-1.amazonses.com>',
    'Delivered-To: ynab@gsdlabs.dev',
    'X-Forwarded-To: ynab@gsdlabs.dev',
    'Date: Fri, 4 Dec 2026 14:21:20 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset="UTF-8"',
    '',
    '<html><body><p>Total £43.73</p><blockquote>PAVOI 14K Yellow Gold</blockquote></body></html>',
  ].join('\r\n');

  it('posts the app\'s envelope with the forwarding address, not ours', async () => {
    const fetchMock = vi.fn(async () => new Response('{"received":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await worker.email(
      {
        raw: new Response(gmailForward).body,
        to: 'ynab@gsdlabs.dev',
        from: 'auto-confirm@amazon.co.uk',
      } as unknown as ForwardableEmailMessage,
      {
        APP_WEBHOOK_URL: 'https://ynab.gsdlabs.dev/api/webhook',
        VERIFICATION_URL: 'https://ynab.gsdlabs.dev/api/inbound/verification',
        INBOUND_ADDRESS: 'ynab@gsdlabs.dev',
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ynab.gsdlabs.dev/api/webhook');

    const body = JSON.parse(String(init.body));
    expect(body.trigger.event.headers['message-id']).toBe('<444555666@eu-west-1.amazonses.com>');
    expect(body.trigger.event.headers.from.value[0].address).toBe('auto-confirm@amazon.co.uk');
    // The forwarding person, so the app files it against the right account.
    expect(body.trigger.event.headers.to.value[0].address).toBe('manuelkuhs@gmail.com');
    expect(body.trigger.event.body.html).toContain('Total £43.73');

    vi.unstubAllGlobals();
  });

  it('gives a message with no message-id a stable synthetic one', async () => {
    const fetchMock = vi.fn(async () => new Response('{"received":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const withoutId = gmailForward
      .split('\r\n')
      .filter((line) => !line.startsWith('Message-ID:'))
      .join('\r\n');

    await worker.email(
      {
        raw: new Response(withoutId).body,
        to: 'ynab@gsdlabs.dev',
        from: 'auto-confirm@amazon.co.uk',
      } as unknown as ForwardableEmailMessage,
      {
        APP_WEBHOOK_URL: 'https://ynab.gsdlabs.dev/api/webhook',
        VERIFICATION_URL: 'https://ynab.gsdlabs.dev/api/inbound/verification',
        INBOUND_ADDRESS: 'ynab@gsdlabs.dev',
      },
    );

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.trigger.event.headers['message-id']).toMatch(
      /^<ynab-emailrouting-[0-9a-f]{64}@gsdlabs\.dev>$/,
    );

    vi.unstubAllGlobals();
  });
});

describe('Gmail forwarding confirmations', () => {
  const gmailConfirmation = [
    'From: forwarding-noreply@google.com',
    'To: ynab@gsdlabs.dev',
    'Subject: Gmail Forwarding Confirmation',
    'Message-ID: <aaa111bbb@google.com>',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset="UTF-8"',
    '',
    '<html><body><p>Gmail Forwarding Confirmation</p><p>Confirmation code: 314159</p>' +
      '<p><a href="https://mail.google.com/mail/u/0/?e=ABC">Confirm forwarding address</a></p>' +
      '</body></html>',
  ].join('\r\n');

  it('are recognised by sender, subject and body', () => {
    expect(isForwardingConfirmation({ from: 'forwarding-noreply@google.com' })).toBe(true);
    expect(isForwardingConfirmation({ subject: 'Gmail Forwarding Confirmation' })).toBe(true);
    expect(isForwardingConfirmation({ body: 'To confirm that you want to forward mail' })).toBe(true);
  });

  it('are not confused with an order email', () => {
    expect(
      isForwardingConfirmation({
        from: 'auto-confirm@amazon.co.uk',
        subject: 'Ordered: PAVOI 14K Yellow Gold',
        body: 'Your order confirmation code: 204-6619432-1614766 Total £43.73',
      }),
    ).toBe(false);
  });

  it('are not confused with ordinary Google mail', () => {
    expect(
      isForwardingConfirmation({
        from: 'notifications@google.com',
        subject: 'Google Workspace weekly update',
        body: 'Your workspace summary',
      }),
    ).toBe(false);
  });

  it('go to the verification route, not the order webhook', async () => {
    const fetchMock = vi.fn(async () => new Response('{"received":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await worker.email(
      {
        raw: new Response(gmailConfirmation).body,
        to: 'ynab@gsdlabs.dev',
        from: 'forwarding-noreply@google.com',
      } as unknown as ForwardableEmailMessage,
      {
        APP_WEBHOOK_URL: 'https://ynab.gsdlabs.dev/api/webhook',
        VERIFICATION_URL: 'https://ynab.gsdlabs.dev/api/inbound/verification',
        INBOUND_ADDRESS: 'ynab@gsdlabs.dev',
      },
    );

    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe('https://ynab.gsdlabs.dev/api/inbound/verification');

    vi.unstubAllGlobals();
  });
});

describe('a message with no readable body', () => {
  it('is sent as raw MIME, so the app can parse it itself', () => {
    const envelope = buildEnvelope(
      {
        messageId: '<x@y>',
        from: { address: 'forwarding-noreply@google.com' },
        subject: 'Gmail Forwarding Confirmation',
      },
      { ...OPTIONS, rawMime: 'From: forwarding-noreply@google.com\r\n\r\nConfirmation code: 314159' },
    );

    expect(envelope.trigger.event.body.html).toBe('');
    expect(envelope.trigger.event.body.raw).toContain('Confirmation code: 314159');
  });

  it('leaves the raw MIME out when a body part was read', () => {
    const envelope = buildEnvelope(
      {
        messageId: '<x@y>',
        from: { address: 'auto-confirm@amazon.co.uk' },
        subject: 'Ordered',
        html: '<p>Total 12.34</p>',
      },
      { ...OPTIONS, rawMime: 'raw mime' },
    );

    expect(envelope.trigger.event.body.raw).toBeUndefined();
    expect(Object.keys(envelope.trigger.event.body)).toEqual(['html', 'text']);
  });
});
