import { describe, it, expect } from 'vitest';
import { extractVisibleAmounts, reconcileAmount } from './order-amount';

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
