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

// Single-match copies of the patterns above, for reading one amount out of a
// line: `String.match` on a /g regex returns whole matches and drops the
// capture groups.
const CURRENCY_AMOUNT_ONE = /([£$€¥₹]|USD|EUR|GBP)\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/i;
const PLAIN_DECIMAL_ONE = /(?<![\d,.])\d{1,3}(?:,\d{3})*\.\d{2}(?![\d])/;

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

// A line that names the order total: "Total", "Total:", "Order total £12.99",
// "Grand total: £12.99". Anything with letters after the label ("Total savings")
// is not a total, and is rejected below.
const TOTAL_LABEL = /^(?:order\s+|grand\s+|amount\s+)?total\b\s*[:\-]?\s*(.*)$/i;

// How many non-empty lines after the label are inspected for the amount.
const TOTAL_LOOKAHEAD_LINES = 3;

/**
 * The order total an email states, and what it says about how many totals there were.
 */
export interface OrderTotal {
  /** The order total, in pounds/dollars/euros (not milliunits). */
  amount: number;
  /** The currency the total was written in, when the email names one. */
  currency: string | null;
  /** How many totals the email stated. */
  count: number;
}

/**
 * Reads the order total out of the email text.
 *
 * WHY THIS EXISTS
 * ---------------
 * An Amazon order confirmation shows the price of every item and then the total
 * of the order. A shipment notice — "Dispatched:", "Out for delivery:" — shows
 * only the price of one item, and never a total, because a Subscribe & Save
 * delivery is a bundle: the email says £3.34 for one roll, while the card was
 * charged £6.01 for the delivery. The model was asked for "a total ... or a
 * line-item price", so it took the line price, and the budget carried a number
 * that was never charged.
 *
 * TWO TEMPLATES, TWO SHAPES
 * -------------------------
 * The older Amazon confirmation repeats a "Total" line after every item:
 *
 *     Games of My Life: The Sunday Time...     £20.00   Total   £20.00
 *     Rooftoppers: From the author of t...      £3.42   Total    £3.42
 *
 * The order total there is the sum of those totals — £23.42, which is what the
 * card was charged. The newer confirmation states one total for the whole
 * order, after the item prices, and that total is the order total even when it
 * is not their sum (a Subscribe & Save discount makes it smaller).
 *
 * So: one total is the order total, several totals are per item and add up.
 *
 * The total is read from the text rather than asked for, because the label is a
 * fact about the email and the amount next to it is a fact about the email: no
 * model judgement is involved, and the same text always gives the same answer.
 *
 * @param text - The plain text of the email body
 * @returns The order total, or null when the email states no total
 */
export function extractOrderTotal(text: string): OrderTotal | null {
  if (!text) return null;

  const lines = text.split('\n');
  const found: Array<{ amount: number; currency: string | null }> = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    const match = trimmed.match(TOTAL_LABEL);
    if (!match) continue;

    // "Total savings" is not a total. The label must be the label and nothing else.
    const inline = match[1] ?? '';
    if (inline && /[A-Za-z]/.test(inline)) continue;

    const inlineAmount = firstAmountIn(inline);
    if (inlineAmount) {
      found.push(inlineAmount);
      continue;
    }

    // The amount is normally on the next non-empty line.
    let scanned = 0;
    for (let j = i + 1; j < lines.length && scanned < TOTAL_LOOKAHEAD_LINES; j++) {
      const next = lines[j].trim();
      if (!next) continue;
      scanned++;
      // A line with words in it is another label (a delivery row, a heading),
      // not the amount.
      if (/[A-Za-z]/.test(next)) break;
      const amount = firstAmountIn(next);
      if (amount) {
        found.push(amount);
        break;
      }
    }
  }

  if (found.length === 0) return null;

  // Totals written in different currencies cannot be added up.
  const currencies = new Set(found.map((t) => t.currency));
  if (currencies.size > 1) return null;

  const amount =
    found.length === 1
      ? found[0].amount
      : Math.round(found.reduce((sum, t) => sum + t.amount, 0) * 100) / 100;

  return { amount, currency: found[0].currency, count: found.length };
}

/**
 * The currency a symbol stands for, as the app names currencies.
 */
function currencyOfSymbol(symbol: string | null): string | null {
  switch (symbol) {
    case '\u00a3':
      return 'GBP';
    case '\u20ac':
      return 'EUR';
    case '$':
      return 'USD';
    case 'GBP':
      return 'GBP';
    case 'EUR':
      return 'EUR';
    case 'USD':
      return 'USD';
    default:
      return null;
  }
}

/**
 * The first amount on a line of text, with the currency symbol it was written
 * with, or a bare two-decimal number.
 */
function firstAmountIn(line: string): { amount: number; currency: string | null } | null {
  if (!line) return null;

  // The global patterns above are used with matchAll, which keeps the capture
  // groups; a plain match on a /g regex does not, so single matches use their
  // own copies.
  const currency = line.match(CURRENCY_AMOUNT_ONE);
  if (currency) {
    const value = Number(currency[2].replace(/,/g, ''));
    if (Number.isFinite(value)) {
      return { amount: value, currency: currencyOfSymbol(currency[1]) };
    }
  }

  const plain = line.match(PLAIN_DECIMAL_ONE);
  if (plain) {
    const value = Number(plain[0].replace(/,/g, ''));
    if (Number.isFinite(value)) return { amount: value, currency: null };
  }

  return null;
}
