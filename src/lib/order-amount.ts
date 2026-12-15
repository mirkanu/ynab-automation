// Keeps the amount the LLM extracted honest by comparing it with the amounts
// that are actually visible in the email.
//
// WHY THIS EXISTS
// ---------------
// On 2026-12-11 a £3.34 Amazon order became a £334.00 YNAB transaction, and
// on 2026-12-13 a £12.65 order became £1,265.00. The cause was in the email,
// not in the parser: Amazon splits a price across `<sup>` elements
// (`<sup>£</sup>3<sup>34</sup>`), so the plain text handed to the model
// contained `£334` — a well-formed amount, one hundred times too large. The
// model reported exactly what it was given.
//
// `htmlToPlainText` now puts the decimal point back before the text reaches
// the model, but the model is still the one reading the amount. This module
// is the second line of defence: when the parsed amount is exactly one
// hundred times a price that is visible in the same email, the parser has
// dropped a decimal point, and the visible price wins.
//
// The correction is deliberately narrow. It only fires when
//   1. the parsed amount is NOT itself a visible price, and
//   2. exactly one visible price is one hundredth of the parsed amount.
// Anything else — a computed total, a price the email never showed, an
// ambiguous email with several prices — is left alone.
//
// Checked against all 337 stored order emails (ActivityLog rows 1-441):
// with the text fix in place this corrects exactly the 10 rows whose parsed
// amount was wrong, and touches none of the others.

// A currency symbol (or a currency code) followed by a number.
const CURRENCY_AMOUNT = /(?:[£$€¥₹]|USD|EUR|GBP)\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/gi;

// A bare amount with exactly two decimal places, e.g. `12.65`. A leading
// thousands group is allowed (`1,265.00`), and the lookbehind keeps the tail
// of a grouped number (`265.00` in `1,265.00`) out of the results — the whole
// number is what counts.
const PLAIN_DECIMAL = /(?<![\d,.])\d{1,3}(?:,\d{3})*\.\d{2}(?![\d])/g;

// Two amounts closer than this are the same amount.
const EPSILON = 0.005;

export interface AmountReconciliation {
  /** The amount to use — the parsed one, or the corrected one. */
  amount: number;
  /** True when the parsed amount was wrong and was corrected. */
  corrected: boolean;
  /** The amount the LLM parsed, before any correction. */
  originalAmount: number;
  /** Every amount visible in the email text, for diagnostics. */
  visibleAmounts: number[];
}

/**
 * Collects every amount that is visible in the email text.
 *
 * @param text - The plain text of the email body
 * @returns The distinct amounts found, in the order they appear
 */
export function extractVisibleAmounts(text: string): number[] {
  if (!text) return [];

  const seen = new Set<number>();

  for (const match of text.matchAll(CURRENCY_AMOUNT)) {
    const value = Number(match[1].replace(/,/g, ''));
    if (Number.isFinite(value)) seen.add(value);
  }

  for (const match of text.matchAll(PLAIN_DECIMAL)) {
    const value = Number(match[0].replace(/,/g, ''));
    if (Number.isFinite(value)) seen.add(value);
  }

  return [...seen].sort((a, b) => a - b);
}

/**
 * Compares a parsed amount with the amounts visible in the email and corrects
 * the one failure that is both common and unambiguous: a decimal point that
 * the parser dropped, which makes the amount exactly one hundred times too
 * large.
 *
 * @param amount - The amount the LLM parsed, in pounds/dollars (not milliunits)
 * @param text - The plain text of the email body
 * @returns The amount to use, and whether it was corrected
 */
export function reconcileAmount(amount: number, text: string): AmountReconciliation {
  const visibleAmounts = extractVisibleAmounts(text);
  const unchanged: AmountReconciliation = {
    amount,
    corrected: false,
    originalAmount: amount,
    visibleAmounts,
  };

  if (!Number.isFinite(amount) || amount <= 0) return unchanged;
  if (visibleAmounts.length === 0) return unchanged;

  // The parsed amount is a price the email actually shows — trust it.
  if (visibleAmounts.some((visible) => Math.abs(visible - amount) < EPSILON)) {
    return unchanged;
  }

  // The parsed amount is exactly one hundred times a visible price: the parser
  // dropped the decimal point. The visible price is the truth.
  const hundredth = visibleAmounts.find(
    (visible) => visible > 0 && Math.abs(amount - visible * 100) < EPSILON,
  );
  if (hundredth !== undefined) {
    return {
      amount: hundredth,
      corrected: true,
      originalAmount: amount,
      visibleAmounts,
    };
  }

  return unchanged;
}
