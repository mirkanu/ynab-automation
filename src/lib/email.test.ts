import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockSimpleParser } = vi.hoisted(() => ({
  mockSimpleParser: vi.fn(),
}));
vi.mock('mailparser', () => ({
  simpleParser: mockSimpleParser,
}));

import {
  extractMessageId,
  extractOriginalSender,
  isFromAmazon,
  extractCategoryHint,
  extractOrderNumber,
  isNonPricedTrackingSubject,
  extractHtmlFromRawMime,
  classifyAmazonEmail,
  normaliseForwardedSubject,
} from './email';

// Minimal valid Pipedream payload matching PAYLOAD.md structure
const validPayload = {
  trigger: {
    event: {
      headers: {
        from: {
          value: [{ address: 'alice@example.com', name: '' }],
          text: 'alice@example.com',
        },
        'message-id': '<8A6ECA90-6F2A-432C-977E-F6622E6BF878@gmail.com>',
        subject: "Fwd: Ordered: 'The Pirates' Treasure'",
        to: {
          value: [{ address: 'empk1lk0u08wjyn@upload.pipedream.net', name: '' }],
          text: 'empk1lk0u08wjyn@upload.pipedream.net',
        },
        date: '2026-03-24T10:08:47.000Z',
      },
      body: {
        html: '<html><body><div>See attached</div><blockquote type="cite"><b>From:</b> "Amazon.co.uk" &lt;auto-confirm@amazon.co.uk&gt;<br>Hello, your order...</blockquote></body></html>',
        htmlUrl: 'https://s3.amazonaws.com/fake-url',
      },
      rawUrl: 'https://s3.amazonaws.com/fake-raw-url',
    },
    trace_id: 'trace-123',
  },
};

const nonAmazonPayload = {
  trigger: {
    event: {
      headers: {
        from: {
          value: [{ address: 'friend@gmail.com', name: 'Friend' }],
          text: 'friend@gmail.com',
        },
        'message-id': '<ABC123@gmail.com>',
        subject: 'Hello there',
      },
      body: {
        html: '<html><body><p>Just a regular email from friend@gmail.com</p></body></html>',
      },
    },
  },
};

describe('extractMessageId', () => {
  it('returns the message-id string from a valid payload', () => {
    const result = extractMessageId(validPayload);
    expect(result).toBe('<8A6ECA90-6F2A-432C-977E-F6622E6BF878@gmail.com>');
  });

  it('returns null when message-id is absent', () => {
    const payload = { trigger: { event: { headers: {}, body: { html: '' } } } };
    expect(extractMessageId(payload)).toBeNull();
  });

  it('returns null for empty payload', () => {
    expect(extractMessageId({})).toBeNull();
  });

  it('returns null for null input', () => {
    expect(extractMessageId(null)).toBeNull();
  });
});

describe('extractOriginalSender', () => {
  it('returns the forwarding user email from a valid payload', () => {
    const result = extractOriginalSender(validPayload);
    expect(result).toBe('alice@example.com');
  });

  it('returns null when from header is absent', () => {
    const payload = { trigger: { event: { headers: {}, body: { html: '' } } } };
    expect(extractOriginalSender(payload)).toBeNull();
  });

  it('returns null for empty payload', () => {
    expect(extractOriginalSender({})).toBeNull();
  });

  it('returns null for null input', () => {
    expect(extractOriginalSender(null)).toBeNull();
  });

  it('does NOT return the Amazon sender — returns the forwarder', () => {
    const result = extractOriginalSender(validPayload);
    expect(result).not.toContain('amazon');
  });
});

// Helper: wrap content in a minimal Gmail-style HTML structure
function gmailHtml(preQuote: string, quoted = '<p>Order details...</p>') {
  return `<html><body><div dir="ltr">${preQuote}</div><blockquote class="gmail_quote">${quoted}</blockquote></body></html>`;
}

describe('extractCategoryHint', () => {
  it('returns null for empty string', () => {
    expect(extractCategoryHint('')).toBeNull();
  });

  it('returns null when no text precedes the blockquote', () => {
    const html = gmailHtml('');
    expect(extractCategoryHint(html)).toBeNull();
  });

  it('returns the category hint typed by the user before the blockquote', () => {
    const html = gmailHtml('<p>Groceries</p>');
    expect(extractCategoryHint(html)).toBe('Groceries');
  });

  it('trims surrounding whitespace from the hint', () => {
    const html = gmailHtml('<p>  groceries  </p>');
    expect(extractCategoryHint(html)).toBe('groceries');
  });

  it('skips blank lines and returns the first non-empty line', () => {
    const html = gmailHtml('<p></p><p>Dining Out</p>');
    expect(extractCategoryHint(html)).toBe('Dining Out');
  });

  it('returns null when only text before blockquote is a Gmail signature', () => {
    const html = `<html><body><div class="gmail_signature" data-smartmail="gmail_signature"><div dir="ltr">Kind regards, Alice</div></div><blockquote class="gmail_quote"><p>Order...</p></blockquote></body></html>`;
    expect(extractCategoryHint(html)).toBeNull();
  });

  it('returns hint when user typed text appears before an auto-signature', () => {
    const html = gmailHtml('<p>Groceries</p><p>Kind regards, Alice</p>');
    expect(extractCategoryHint(html)).toBe('Groceries');
  });

  it('returns null when only pre-blockquote text is "-- " sig delimiter', () => {
    const html = gmailHtml('<p>--</p>');
    expect(extractCategoryHint(html)).toBeNull();
  });

  it('returns null when only pre-blockquote text is "Sent from my iPhone"', () => {
    const html = gmailHtml('<p>Sent from my iPhone</p>');
    expect(extractCategoryHint(html)).toBeNull();
  });

  it('returns null when only pre-blockquote text is "Best regards, ..."', () => {
    const html = gmailHtml('<p>Best regards, Bob</p>');
    expect(extractCategoryHint(html)).toBeNull();
  });

  it('returns null when only pre-blockquote text is "Thanks,"', () => {
    const html = gmailHtml('<p>Thanks,</p>');
    expect(extractCategoryHint(html)).toBeNull();
  });

  it('does not return text inside the blockquote', () => {
    const html = `<html><body><blockquote><p>Clothing</p></blockquote></body></html>`;
    expect(extractCategoryHint(html)).toBeNull();
  });

  it('returns null when there is no blockquote and no meaningful text', () => {
    expect(extractCategoryHint('<html><body></body></html>')).toBeNull();
  });
});

describe('extractOrderNumber', () => {
  it('extracts order number despite a hidden RTL-embedding char between "#" and digits', () => {
    const html = '<html><body>Order # ‫204-6619432-1614766<br>Thanks!</body></html>';
    expect(extractOrderNumber(html)).toBe('204-6619432-1614766');
  });

  it('matches an order number inside a tracking URL query param, no label needed', () => {
    const html = '<a href="https://track.amazon.co.uk/track?orderID=204-6619432-1614766">Track package</a>';
    expect(extractOrderNumber(html)).toBe('204-6619432-1614766');
  });

  it('returns null when no order number pattern is present', () => {
    expect(extractOrderNumber('<html>no order number here</html>')).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(extractOrderNumber('')).toBeNull();
  });

  it('returns the first match when two different order numbers are present', () => {
    const html = 'Order 111-2222222-3333333 replaces order 444-5555555-6666666';
    expect(extractOrderNumber(html)).toBe('111-2222222-3333333');
  });
});

describe('isNonPricedTrackingSubject', () => {
  it('returns true for "Out for delivery:" from a tracking-only sender', () => {
    expect(isNonPricedTrackingSubject('Out for delivery: "Anker USB-C Cable"', 'shipment-tracking@amazon.co.uk')).toBe(true);
  });

  it('returns true for "Delivered:" from a tracking-only sender', () => {
    expect(isNonPricedTrackingSubject('Delivered: "Anker USB-C Cable"', 'shipment-tracking@amazon.co.uk')).toBe(true);
  });

  it('returns true for "Arriving today:" from a tracking-only sender', () => {
    expect(isNonPricedTrackingSubject('Arriving today: Your Amazon.co.uk order', 'shipment-tracking@amazon.co.uk')).toBe(true);
  });

  it('matches case-insensitively', () => {
    expect(isNonPricedTrackingSubject('OUT FOR DELIVERY: item', 'shipment-tracking@amazon.co.uk')).toBe(true);
  });

  it('returns false for "Dispatched:" subjects — those still need Claude parsing and dedup', () => {
    expect(isNonPricedTrackingSubject('Dispatched: "Anker USB-C Cable"', 'shipment-tracking@amazon.co.uk')).toBe(false);
  });

  it('returns false when sender is not a tracking-type sender, even with a matching subject', () => {
    expect(isNonPricedTrackingSubject('Out for delivery: "Anker USB-C Cable"', 'auto-confirm@amazon.co.uk')).toBe(false);
  });

  it('returns false when subject is null', () => {
    expect(isNonPricedTrackingSubject(null, 'shipment-tracking@amazon.co.uk')).toBe(false);
  });

  it('returns false when senderEmail is null', () => {
    expect(isNonPricedTrackingSubject('Out for delivery: item', null)).toBe(false);
  });
});

describe('isFromAmazon', () => {
  it('returns true when body HTML contains @amazon.co.uk', () => {
    expect(isFromAmazon(validPayload)).toBe(true);
  });

  it('returns false for a non-Amazon email', () => {
    expect(isFromAmazon(nonAmazonPayload)).toBe(false);
  });

  it('returns true when body HTML contains @amazon.com', () => {
    const payload = {
      trigger: {
        event: {
          headers: { 'message-id': '<x@gmail.com>' },
          body: {
            html: '<blockquote><b>From:</b> "Amazon" &lt;ship-confirm@amazon.com&gt;</blockquote>',
          },
        },
      },
    };
    expect(isFromAmazon(payload)).toBe(true);
  });

  it('returns true when body HTML contains @amazon.de', () => {
    const payload = {
      trigger: {
        event: {
          headers: { 'message-id': '<y@gmail.com>' },
          body: {
            html: '<blockquote>From: auto-confirm@amazon.de</blockquote>',
          },
        },
      },
    };
    expect(isFromAmazon(payload)).toBe(true);
  });

  it('returns false when body HTML is absent', () => {
    const payload = { trigger: { event: { headers: {}, body: {} } } };
    expect(isFromAmazon(payload)).toBe(false);
  });

  it('returns false for empty payload', () => {
    expect(isFromAmazon({})).toBe(false);
  });

  it('returns false for null input', () => {
    expect(isFromAmazon(null)).toBe(false);
  });
});

describe('extractHtmlFromRawMime', () => {
  beforeEach(() => {
    mockSimpleParser.mockReset();
  });

  it('returns the HTML body when the raw MIME email has an HTML part', async () => {
    mockSimpleParser.mockResolvedValue({ html: '<html>hello</html>', text: 'plain' });
    const result = await extractHtmlFromRawMime('raw mime text');
    expect(result).toBe('<html>hello</html>');
    expect(mockSimpleParser).toHaveBeenCalledWith('raw mime text');
  });

  it('returns the plain text body when no HTML part exists', async () => {
    mockSimpleParser.mockResolvedValue({ html: false, text: 'plain body' });
    const result = await extractHtmlFromRawMime('raw mime text');
    expect(result).toBe('plain body');
  });

  it('returns null when simpleParser rejects', async () => {
    mockSimpleParser.mockRejectedValue(new Error('parse failure'));
    const result = await extractHtmlFromRawMime('raw mime text');
    expect(result).toBeNull();
  });

  it('returns null for empty/falsy raw input without calling simpleParser', async () => {
    const result = await extractHtmlFromRawMime('');
    expect(result).toBeNull();
    expect(mockSimpleParser).not.toHaveBeenCalled();
  });
});

// The nine Amazon emails Emily-Kate received for her Subscribe & Save items, as
// they arrive: the original message for the ones Amazon sends directly, and the
// manually forwarded copies for the ones she forwarded by hand.
describe('classifyAmazonEmail', () => {
  const cases: Array<{ subject: string; sender: string; expected: string }> = [
    {
      subject: 'Ordered: ‘Nature\'s Best Multi, Max...’ and 3 more items',
      sender: 'auto-confirm@amazon.co.uk',
      expected: 'order_confirmation',
    },
    {
      subject: 'Fwd: Dispatched: ‘Breathe Right, Original...’',
      sender: 'shipment-tracking@amazon.co.uk',
      expected: 'shipment_notice',
    },
    {
      subject: 'Fwd: Dispatched: ‘Breathe Right, Original...’',
      sender: 'shipment-tracking@amazon.co.uk',
      expected: 'shipment_notice',
    },
    {
      subject: 'Fwd: Out for delivery: ‘Breathe Right, Original...’ and 2 more items',
      sender: 'shipment-tracking@amazon.co.uk',
      expected: 'shipment_notice',
    },
    {
      subject: 'Fwd: Out for delivery: ‘Breathe Right, Original...’',
      sender: 'shipment-tracking@amazon.co.uk',
      expected: 'shipment_notice',
    },
    {
      subject: 'Fwd: Out for delivery: ‘Nature\'s Best Multi, Max...’ and 3 more items',
      sender: 'shipment-tracking@amazon.co.uk',
      expected: 'shipment_notice',
    },
    {
      subject: 'Delivered: "Nature\'s Best Multi, Max..." and 3 more items',
      sender: 'order-update@amazon.co.uk',
      expected: 'shipment_notice',
    },
    {
      subject: 'Reminder about your upcoming Subscribe & Save delivery and charge',
      sender: 'no-reply@amazon.co.uk',
      expected: 'subscription_notice',
    },
    {
      subject: 'Your new subscription',
      sender: 'no-reply@amazon.co.uk',
      expected: 'subscription_notice',
    },
  ];

  it.each(cases)('classifies "$subject" as $expected', ({ subject, sender, expected }) => {
    expect(classifyAmazonEmail(subject, sender)).toBe(expected);
  });

  it('returns null for an email from a retailer that is not Amazon', () => {
    expect(classifyAmazonEmail('Your receipt from Nexus Mods', 'noreply@nexusmods.com')).toBeNull();
  });

  it('returns null for an Amazon order confirmation sender with an unknown subject', () => {
    expect(classifyAmazonEmail('Something new from Amazon', 'auto-confirm@amazon.co.uk')).toBeNull();
  });

  it('returns null for a missing subject or sender', () => {
    expect(classifyAmazonEmail(null, 'auto-confirm@amazon.co.uk')).toBeNull();
    expect(classifyAmazonEmail('Ordered: something', null)).toBeNull();
  });

  it('matches the sender address case-insensitively', () => {
    expect(classifyAmazonEmail('Ordered: something', 'Auto-Confirm@Amazon.co.uk')).toBe(
      'order_confirmation',
    );
  });
});

describe('normaliseForwardedSubject', () => {
  it('removes a single forwarding prefix', () => {
    expect(normaliseForwardedSubject('Fwd: Dispatched: something')).toBe('Dispatched: something');
  });

  it('removes several prefixes in a row', () => {
    expect(normaliseForwardedSubject('Fwd: Re: FW: Dispatched: something')).toBe(
      'Dispatched: something',
    );
  });

  it('leaves a subject without a prefix alone', () => {
    expect(normaliseForwardedSubject('Dispatched: something')).toBe('Dispatched: something');
  });
});
