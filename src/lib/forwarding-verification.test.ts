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
});
