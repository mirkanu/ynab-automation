# Proposal

## Why

Two YNAB transactions created by the app were inflated by a factor of one
hundred:

| Date | Account | Memo | Created | Should be |
|---|---|---|---|---|
| 2026-12-11 | Wise (GBP) | `Emily-Kate: 2 x by Amazon Super Absorbent Kitchen...` | **−£334.00** | −£3.34 |
| 2026-12-13 | Wise (GBP) | `Emily-Kate: 4 items: Nature's Best Multi, Max Multivit...` | **−£1,265.00** | −£12.65 |

The cause is in the email, not in the parser's judgement. Amazon's responsive
order emails render a price as three separate pieces — the currency symbol,
the whole units and the pence — each in its own `<sup>` element:

```html
<sup style="font-size:10px">£</sup>3<sup style="font-size:10px">34</sup>
```

`htmlToPlainText` strips the tags, which concatenates the three pieces into
`£334`. That is a perfectly well-formed amount, so the model reported it
faithfully and the app wrote a transaction one hundred times too large. The
true prices are in the same email, in the element's `aria-label`
(`{amount=3.34, currencyCode={smallestAmount=0.01, code=GBP}}`) — but that
attribute was discarded with the tag.

The defect is not confined to the two transactions. Ten of the 337 stored
order emails were parsed this way; the other eight were caught as duplicate
orders and created nothing. They would have become transactions had the
order-number de-duplication not been there.

## What Changes

- **The decimal point survives tag stripping.** `htmlToPlainText` recognises a
  price split across `<sup>` elements and rewrites it with the decimal point
  in place, so the model is shown `£3.34` rather than `£334`. The rewrite is
  narrow: the pence group must be exactly two digits and the whole-amount
  group one to three, so ordinary superscripts (`m²`) are untouched.
- **A second line of defence at the amount.** A new module compares the
  amount the model returned with the amounts visible in the same email. When
  the parsed amount is exactly one hundred times a visible price, the parser
  dropped a decimal point and the visible price wins. The correction is
  recorded in the activity log (`amountCorrectedFrom`) so the original value
  is not lost.
- **The two wrong transactions are corrected in the budget**, in place, to
  −£3.34 and −£12.65. Neither has a bank-imported counterpart, so no
  duplicate is created.

## Capabilities

### New Capabilities

- `ynab-order-amount`: what the app may write to YNAB as an order amount —
  where the amount comes from, what the email text must still contain when
  it is read, and what has to happen when the two disagree.

### Modified Capabilities

None. `ynab-email-inbound` is untouched: the defect is in how an email is
read, not in how it arrives.

## Impact

- **On the app**: `src/lib/html-text.ts` (the price rewrite),
  `src/lib/order-amount.ts` (new — the amount check),
  `src/lib/claude.ts` (the check runs on every parse) and
  `src/app/api/webhook/route.ts` (the correction is logged).
- **On YNAB**: two transactions change amount. Nothing else moves.
- **On the tracker**: `mirkanu/ynab-automation#9` — the claim on this work.
- **Not affected**: the inbound path, the Worker, the retry worker, the
  duplicate detection, and every transaction already recorded.
