import { describe, it, expect } from 'vitest';
import { extractVisibleAmounts, reconcileAmount, extractOrderTotal } from './order-amount';

describe('extractVisibleAmounts', () => {
  it('finds currency-prefixed amounts', () => {
    expect(extractVisibleAmounts('Total £12.65 today')).toEqual([12.65]);
  });

  it('finds amounts with thousands separators', () => {
    expect(extractVisibleAmounts('Paid $1,265.00')).toEqual([1265]);
  });

  it('finds currency amounts without decimals', () => {
    expect(extractVisibleAmounts('Price £45')).toEqual([45]);
  });

  it('finds bare amounts with two decimal places', () => {
    expect(extractVisibleAmounts('total 18.34 charged')).toEqual([18.34]);
  });

  it('ignores numbers that are not amounts', () => {
    expect(extractVisibleAmounts('Order 204-2950510-9273100 on 2026-12-11')).toEqual([]);
  });

  it('returns nothing for empty text', () => {
    expect(extractVisibleAmounts('')).toEqual([]);
  });
});

describe('reconcileAmount', () => {
  it('leaves an amount alone when the email shows the same price', () => {
    const result = reconcileAmount(12.65, 'Total £12.65');

    expect(result.corrected).toBe(false);
    expect(result.amount).toBe(12.65);
  });

  it('corrects an amount that is one hundred times a visible price', () => {
    // The £3.34 order of 2026-12-11, parsed as £334.
    const result = reconcileAmount(334, 'Dispatched\n£3.34');

    expect(result.corrected).toBe(true);
    expect(result.amount).toBe(3.34);
    expect(result.originalAmount).toBe(334);
  });

  it('corrects the £12.65 order of 2026-12-13, parsed as £1265', () => {
    const result = reconcileAmount(1265, '£12.65');

    expect(result.corrected).toBe(true);
    expect(result.amount).toBe(12.65);
  });

  it('leaves a legitimate large amount alone', () => {
    const result = reconcileAmount(1265, '£1,265.00');

    expect(result.corrected).toBe(false);
    expect(result.amount).toBe(1265);
  });

  it('leaves an amount alone when the email shows no price at all', () => {
    const result = reconcileAmount(334, 'Your package was dispatched');

    expect(result.corrected).toBe(false);
    expect(result.amount).toBe(334);
  });

  it('leaves a computed total alone when it differs from every visible price', () => {
    // £12.65 of items plus £3.00 delivery is a £15.65 total the email may
    // never spell out.
    const result = reconcileAmount(15.65, '£12.65 £3.00');

    expect(result.corrected).toBe(false);
    expect(result.amount).toBe(15.65);
  });

  it('leaves zero, negative and non-finite amounts alone', () => {
    expect(reconcileAmount(0, '£3.34').corrected).toBe(false);
    expect(reconcileAmount(-3.34, '£3.34').corrected).toBe(false);
    expect(reconcileAmount(Number.NaN, '£3.34').corrected).toBe(false);
  });

  it('does not correct when the parsed amount is itself a visible price', () => {
    // Both £3.34 and £334 appear in the text; £334 is what the parser said.
    const result = reconcileAmount(334, '£3.34 and £334');

    expect(result.corrected).toBe(false);
    expect(result.amount).toBe(334);
  });
});

// The pricing block of the Amazon order confirmation of 2026-12-05
// (ActivityLog id 411), as `htmlToPlainText` renders it.
const DEC_5_CONFIRMATION = [
  'Order # 204-2415466-6524359',
  '',
  'View or edit order',
  '',
  'Amazon Basics 4-Pack Rechargeable...',
  '',
  'Sold by Amazon.co.uk',
  '',
  'Condition: New',
  '',
  'Quantity: 1',
  '',
  '£5.29',
  '',
  'Total',
  '',
  '£5.29',
  '',
].join('\n');

// The pricing block of the Amazon order confirmation of 2026-12-12 for
// Emily-Kate's bundle order (order 202-7135069-0155562). Four items, and the
// total of the whole delivery — which is what the card was charged.
const DEC_12_CONFIRMATION = [
  'Order # 202-7135069-0155562',
  '',
  'View or edit order',
  '',
  'Breathe Right, Clear Nasal Strips...',
  '',
  'Sold by Amazon.co.uk',
  '',
  'Condition: New',
  '',
  'Quantity: 1',
  '',
  '£5.15',
  '',
  "Nature's Best Multi, Max Multivit...",
  '',
  'Sold by Pattern UK',
  '',
  'Condition: New',
  '',
  'Quantity: 1',
  '',
  '£12.65',
  '',
  'Eco Style Olive Oil Eco Styler Ha...',
  '',
  'Sold by Amazon.co.uk',
  '',
  'Condition: New',
  '',
  'Quantity: 1',
  '',
  '£4.05',
  '',
  "Nature's Best Multi, Max Multivit...",
  '',
  'Sold by Pattern UK',
  '',
  'Condition: New',
  '',
  'Quantity: 1',
  '',
  '£12.65',
  '',
  'Total',
  '',
  '£32.77',
].join('\n');

// The pricing block of the Amazon shipment notice of 2026-12-11
// (ActivityLog id 431): one line, quantity two, and no total anywhere.
const DEC_11_DISPATCHED = [
  'Order # 204-2950510-9273100',
  '',
  'Track package',
  '',
  'by Amazon Super Absorbent Kitchen...',
  '',
  'Sold by Amazon.co.uk',
  '',
  'Condition: New',
  '',
  'Quantity: 2',
  '',
  '£3.34',
].join('\n');

describe('extractOrderTotal', () => {
  it('reads the total of the 2026-12-05 order confirmation', () => {
    expect(extractOrderTotal(DEC_5_CONFIRMATION)).toEqual({
      amount: 5.29,
      currency: 'GBP',
      count: 1,
    });
  });

  it('reads the total of the 2026-12-12 bundle order confirmation', () => {
    expect(extractOrderTotal(DEC_12_CONFIRMATION)).toEqual({
      amount: 32.77,
      currency: 'GBP',
      count: 1,
    });
  });

  it('finds no total in a shipment notice that carries one line price', () => {
    expect(extractOrderTotal(DEC_11_DISPATCHED)).toBeNull();
  });

  it('reads a total that is written on the same line as its label', () => {
    expect(extractOrderTotal('Order total: £32.77')).toEqual({
      amount: 32.77,
      currency: 'GBP',
      count: 1,
    });
    expect(extractOrderTotal('Total £12.65')).toEqual({
      amount: 12.65,
      currency: 'GBP',
      count: 1,
    });
  });

  it('reads a total that is written on the line after its label', () => {
    expect(extractOrderTotal('Subtotal £10.00\nTotal\n£12.77')).toEqual({
      amount: 12.77,
      currency: 'GBP',
      count: 1,
    });
  });

  it('adds up the totals of an order that states one per item', () => {
    // The 2026-11-11 order (202-1459946-0483567): two items, each with its own
    // "Total" line, and the card was charged £23.42.
    const text = [
      'Games of My Life: The Sunday Time...',
      '',
      'Quantity: 1',
      '',
      '£20.00',
      '',
      'Total',
      '',
      '£20.00',
      '',
      'Rooftoppers: From the author of t...',
      '',
      'Quantity: 1',
      '',
      '£3.42',
      '',
      'Total',
      '',
      '£3.42',
    ].join('\n');

    expect(extractOrderTotal(text)).toEqual({ amount: 23.42, currency: 'GBP', count: 2 });
  });

  it('keeps the currency the total was written in', () => {
    // A currency-converted order: the item price is in pounds, the total in euros.
    const text = ['Quantity: 1', '', '£22.95', '', 'Total', '', '€27.41'].join('\n');

    expect(extractOrderTotal(text)).toEqual({ amount: 27.41, currency: 'EUR', count: 1 });
  });

  it('finds no total when the totals are written in different currencies', () => {
    const text = ['Total', '', '£12.00', '', 'Total', '', '€9.00'].join('\n');

    expect(extractOrderTotal(text)).toBeNull();
  });

  it('ignores a label that is followed by words rather than an amount', () => {
    expect(extractOrderTotal('Total savings\n£12.65')).toBeNull();
  });

  it('returns null when the email states no total', () => {
    expect(extractOrderTotal('Quantity: 2\n£3.34')).toBeNull();
    expect(extractOrderTotal('')).toBeNull();
  });
});
