# Design

## The failure, precisely

Amazon's order email carries the price twice:

```html
<span role="region" aria-label="{amount=3.34, currencyCode={smallestAmount=0.01, code=GBP}}">
  <span style="font-size:18px"><sup style="font-size:10px">£</sup>3<sup style="font-size:10px">34</sup></span>
</span>
```

The `aria-label` holds the true amount. The visible text holds it split in
two. `htmlToPlainText` discards attributes along with the tag they sit on, so
the model was shown the split version and nothing else. The plain text of the
2026-12-11 email was 548 characters, and the only price in it was `£334`.

Two things had to be true for this to reach the budget:

1. The split price survived as `£334` — a well-formed amount, so the parser
   had no reason to doubt it.
2. The model reported what it was shown. It did: `{"amount": 334, ...}`.

Nothing in the app was checking the parsed amount against anything else. The
app trusted the model completely, which is the right default for a parser and
the wrong default for a number that becomes money.

## Two defences, in this order

**First: stop producing the wrong text.** `normaliseSplitPrices` runs on the
raw HTML, before the tags are stripped, and rewrites three shapes of split
price:

| Shape | Becomes |
|---|---|
| `<sup>£</sup>3<sup>34</sup>` | `£3.34` |
| `<sup>£12</sup><sup>65</sup>` | `£12.65` |
| `£3<sup>34</sup>` | `£3.34` |

The pence group must be exactly two digits and the whole-amount group one to
three. A price of less than a pound (`<sup>£</sup>0<sup>05</sup>`) works; an
ordinary superscript (`m<sup>2</sup>`) does not match and is left alone. The
decimal point is inserted before the `<sup>` that holds the pence, so the
existing tag-stripping step removes the markup and leaves `£3.34`.

**Second: check the number against the email.** The model still reads the
amount, so the app now checks what it read. `reconcileAmount` collects the
amounts visible in the same plain text — currency-prefixed numbers and bare
two-decimal amounts — and applies two rules:

- The parsed amount is itself a visible price → unchanged. The model read the
  email correctly.
- The parsed amount is exactly one hundred times a visible price → the
  decimal point was dropped, and the visible price is used.

Nothing else is corrected. A computed total (`£12.65` of items plus `£3.00`
delivery is `£15.65`), an amount the email never showed, and an email with
no price at all are all left as the model returned them.

The one-hundred relation is deliberately the only one. It is the relation the
failure actually takes, and it is unambiguous: there is exactly one number
that is one hundredth of the parsed amount.

## Why not read the `aria-label`?

It is the most precise source in the email — `{amount=3.34, ...}` — and it is
unambiguous. It is also Amazon's internal markup: it exists only in some
templates, it is not a contract, and it would be a parser that works for one
retailer. The visible price, repaired, is what every retailer agrees to
show. The `aria-label` is the evidence that the repair is right, not the
mechanism.

## Why correct rather than reject?

Rejecting a parse means no transaction, an error email to the operator, and
a transaction to add by hand — for a value the email states plainly. The
correction keeps the order and makes the number match the receipt, and it is
recorded (`amountCorrectedFrom`) so the log shows what the model said and
what was written.

## Evidence

The change was checked against every stored order email — all 337
`ActivityLog` rows that carry a body:

- With the text repair in place, the price in the plain text changes for
  every affected row: `[5.64, 564.0]` becomes `[5.64]`, `[21.99, 219.0]`
  becomes `[21.99]`.
- The amount check then fires on exactly ten rows — the ten whose parsed
  amount was wrong — and on none of the other 327.

Without the text repair the same check would fire on 116 rows, most of them
correctly parsed, because the broken text contained both `£5.64` and `£564`.
That is why the repair comes first and the check comes second: the check is
only safe once the text it reads is true.

## What happens to the two wrong transactions

They are updated in place, not deleted and recreated, so their ids, dates,
accounts, memos and payees stay as they are:

- `889c7ee6-bb1c-40fc-9aa1-ac51d4246059` — 2026-12-11, −£334.00 → −£3.34
- `d66c8140-2409-4ec2-8324-9ef1c869c2d7` — 2026-12-13, −£1,265.00 → −£12.65

Neither has a bank-imported counterpart (the `Wise (GBP)` account has no
matching import for either amount), so the correction leaves one transaction
each. The two `ActivityLog` rows are updated to carry the corrected amount
and the original, so the log agrees with the budget.

## Risk

- **A price that really is one hundred times another visible price.** The
  check would correct it. That means an order of £12.65 with a £1,265.00
  line somewhere in the same email — a gift-card balance, a saved card
  total. The check only fires when the parsed amount is *not itself* a
  visible price, so this needs a £12.65 order whose email shows £1,265.00
  and no £12.65. No such email is in the 337 stored.
- **A retailer that splits prices in a way the repair does not match.** The
  repair covers three shapes. An unmatched shape leaves the broken price in
  the text, and the check then compares the parsed amount against it — the
  check still catches a one-hundred error, and the amount is at least
  consistent with what the email shows.
