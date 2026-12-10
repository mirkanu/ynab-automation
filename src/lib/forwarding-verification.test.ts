import { describe, expect, it } from 'vitest';
import {
  extractForwardingConfirmation,
  isForwardingConfirmation,
} from './forwarding-verification';

describe('isForwardingConfirmation', () => {
  it('recognises Gmail\'s confirmation by its sender', () => {
    expect(
      isForwardingConfirmation({ from: 'forwarding-noreply@google.com', subject: 'Anything' }),
    ).toBe(true);
    expect(
      isForwardingConfirmation({ from: 'noreply-spamd@google.com', subject: 'Anything' }),
    ).toBe(true);
  });

  it('recognises it by its subject', () => {
    expect(
      isForwardingConfirmation({
        from: 'someone@example.com',
        subject: 'Gmail Forwarding Confirmation',
      }),
    ).toBe(true);
  });

  it('recognises it by its body', () => {
    expect(
      isForwardingConfirmation({
        from: 'someone@example.com',
        body: 'To confirm that you want to forward mail to this address',
      }),
    ).toBe(true);
  });

  it('does not mistake a retailer order email for it', () => {
    // An order email with a confirmation code is still an order email.
    expect(
      isForwardingConfirmation({
        from: 'auto-confirm@amazon.co.uk',
        subject: 'Ordered: PAVOI 14K Yellow Gold',
        body: 'Your order confirmation code: 204-6619432-1614766 Total £43.73',
      }),
    ).toBe(false);
  });

  it('does not treat ordinary Google mail as it', () => {
    expect(
      isForwardingConfirmation({
        from: 'notifications@google.com',
        subject: 'Google Workspace weekly update',
        body: 'Your workspace summary for this week',
      }),
    ).toBe(false);
  });
});

describe('extractForwardingConfirmation', () => {
  it('reads the code next to the words "Confirmation code"', () => {
    const html = `
      <html><body>
        <p>Gmail Forwarding Confirmation</p>
        <p>Confirmation code: 314159</p>
        <p><a href="https://mail.google.com/mail/u/0/?e=ABC">Confirm forwarding address</a></p>
      </body></html>`;

    const result = extractForwardingConfirmation(html);
    expect(result.code).toBe('314159');
    expect(result.link).toContain('mail.google.com');
  });

  it('reads the code when the markup splits the label from the number', () => {
    const html = `
      <html><body><table><tr><td>Confirmation<br>code:</td><td>271828</td></tr></table></body></html>`;

    expect(extractForwardingConfirmation(html).code).toBe('271828');
  });

  it('prefers the confirmation link over a footer link', () => {
    const html = `
      <html><body>
        <a href="https://support.google.com/mail/answer/10957">Help</a>
        <a href="https://accounts.google.com/ServiceLogin?continue=https://mail.google.com/mail/u/0/?confirm=1&amp;id=ABC">Confirm</a>
      </body></html>`;

    expect(extractForwardingConfirmation(html).link).toContain('confirm=1');
  });

  it('returns nothing for a body with no code', () => {
    expect(extractForwardingConfirmation('<html><body><p>Hello</p></body></html>')).toEqual({
      code: null,
      link: null,
    });
  });

  it('copes with an empty body', () => {
    expect(extractForwardingConfirmation('')).toEqual({ code: null, link: null });
  });

  it('reads the code out of a plain-text body, the way Gmail sent it', () => {
    // The real message on 2026-12-10 arrived with no HTML part at all.
    const text = [
      'Gmail Forwarding Confirmation',
      '',
      'You asked to forward mail from manuelkuhs@gmail.com to ynab@gsdlabs.dev.',
      '',
      'To confirm this request, please paste the following confirmation code into the',
      "verification box in Gmail's Forwarding and POP/IMAP settings:",
      '',
      '314159',
      '',
      'If you did not request this, ignore this email.',
    ].join('\n');

    expect(extractForwardingConfirmation(text).code).toBe('314159');
  });

  it('does not read a slice of an order number as a code', () => {
    expect(
      extractForwardingConfirmation('Your order confirmation code: 204-6619432-1614766').code,
    ).toBeNull();
  });

  it('does not read a code out of a message that is not a confirmation', () => {
    expect(extractForwardingConfirmation('Order 204-6619432-1614766 total 43.73').code).toBeNull();
  });

  it('recognises a confirmation whose phrase is split by markup', () => {
    expect(
      isForwardingConfirmation({
        from: 'someone@example.com',
        body: 'To confirm that you <b>want</b> to forward mail to this address',
      }),
    ).toBe(true);
  });
});
