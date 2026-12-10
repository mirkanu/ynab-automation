import { describe, expect, it } from 'vitest';
import PostalMime from 'postal-mime';
import { buildEnvelope, type ParsedMessage } from './envelope';
import { deliver } from './deliver';
import { toParsedMessage } from './index';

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
