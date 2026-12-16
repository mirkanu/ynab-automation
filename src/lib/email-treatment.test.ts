import { describe, it, expect } from 'vitest';
import { treatEmail } from './email-treatment';

const ORDER_CONFIRMATION =
  '<html><body>Order # 202-7135069-0155562<br>Quantity: 1<br>£5.15<br>Total<br>£32.77</body></html>';

describe('treatEmail', () => {
  it('skips an Amazon shipment notice', () => {
    const result = treatEmail({
      subject: 'Dispatched: ‘Breathe Right, Original...’',
      senderEmail: 'shipment-tracking@amazon.co.uk',
      html: '<html><body>Quantity: 2<br>£3.34</body></html>',
      bodyTruncated: false,
    });

    expect(result.skip).toBe('shipment_notice');
    expect(result.status).toBe('no_price_expected');
  });

  it('skips an Amazon subscription notice', () => {
    const result = treatEmail({
      subject: 'Reminder about your upcoming Subscribe & Save delivery and charge',
      senderEmail: 'no-reply@amazon.co.uk',
      html: '<html><body>1 unit(s) every 3 weeks<br>New price: £12.53</body></html>',
      bodyTruncated: false,
    });

    expect(result.skip).toBe('subscription_notice');
    expect(result.status).toBe('subscription_notice');
  });

  it('skips an Amazon email that states no order total', () => {
    const result = treatEmail({
      subject: 'Something new from Amazon',
      senderEmail: 'auto-confirm@amazon.co.uk',
      html: '<html><body>£12.99</body></html>',
      bodyTruncated: false,
    });

    expect(result.skip).toBe('no_total');
  });

  it('treats an Amazon email that states a total as an order', () => {
    const result = treatEmail({
      subject: 'Ordered: ‘Nature’s Best Multi...’ and 3 more items',
      senderEmail: 'auto-confirm@amazon.co.uk',
      html: ORDER_CONFIRMATION,
      bodyTruncated: false,
    });

    expect(result.skip).toBeNull();
  });

  it('does not skip a truncated body — that email states a total the copy does not', () => {
    const result = treatEmail({
      subject: 'Ordered: ‘Something’',
      senderEmail: 'auto-confirm@amazon.co.uk',
      html: 'a'.repeat(100000),
      bodyTruncated: true,
    });

    expect(result.skip).toBeNull();
  });

  it('leaves another retailer’s email alone', () => {
    const result = treatEmail({
      subject: 'Your receipt from Nexus Mods',
      senderEmail: 'noreply@nexusmods.com',
      html: '<html><body>£8.63</body></html>',
      bodyTruncated: false,
    });

    expect(result.skip).toBeNull();
  });
});
