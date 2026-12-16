# Proposal

## Why

Amazon sends three different kinds of email for a purchase, and only one of them
carries an order total. The app parses every Amazon email as an order, so it
writes a **line-item price** where the card was charged a **bundle total**, and
it writes a transaction for a **Subscribe & Save reminder** whose charge has
not happened yet. The result is wrong amounts and duplicate transactions in
the budget, and a stream of "add this manually" alerts for mail that was never
an order.

Measured on 2026-12-16 against Emily-Kate's nine Amazon emails and the live
budget:

| Email | Carries | The app writes | The card charges |
|---|---|---|---|
| `Ordered: 'Nature's Best Multi...' and 3 more items` (Dec 12) | `Total £32.77` | not forwarded, so never seen | **£32.77** (imported, uncategorised) |
| `Dispatched:` for the same order | one line price, £12.65 | **£12.65** (Dec 13) | — |
| `Reminder about your upcoming Subscribe & Save delivery and charge` (Dec 12) | `Last price: £9.97`, `New price: £12.53`, arriving Dec 21 | a unit price, before the charge | not yet charged |
| `Dispatched:` / `Out for delivery:` (3 emails) | nothing, or one line price | £0 → `invalid_amount` alert | — |

In the live budget, 780 Amazon transactions since 2025 carry **244 with no
memo** and **9 uncategorised** (all from Dec 11–15), and 6 of the 7 Amazon
transactions the app wrote itself have no same-amount bank counterpart — the
number in the app and the number on the card are different numbers.

## What Changes

- **Amazon emails are classified before the model is called.** An order
  confirmation, a shipment notice and a pre-charge Subscribe & Save notice are
  told apart. Shipment notices and pre-charge notices write **no transaction
  and raise no alert**; they are recorded in the log under their own status,
  the way `no_price_expected` already handles delivery-status mail.
- **The order total is the amount.** When an order confirmation carries a
  total, that total is what is written. A line-item price is never used as
  the amount of an order, and when the email carries no total, no transaction
  is written.
- **The bank import carries the charge; the email carries the description.**
  Where the budget already holds a bank-imported transaction for the same
  account, date and amount, the email's description is written onto that
  transaction instead of creating a second one, so the charge is carried once
  and carries a memo.
- **The budget is corrected.** The transaction the app wrote at £12.65 for the
  £32.77 order is corrected, and the uncategorised Amazon imports from
  Dec 11–15 are categorised and given a memo.

No Gmail filter change is needed: Emily-Kate's `auto-confirm@amazon.co.uk`
filter already forwards the order confirmations, which are the only Amazon
emails that carry a total.

## Capabilities

### New Capabilities

- `ynab-amazon-emails`: how an Amazon email is classified, and what each
  class of email may contribute to the budget — the order confirmation, the
  shipment notice and the pre-charge subscription notice.
- `ynab-bank-import-matching`: how an email-derived transaction is matched to
  a bank-imported transaction on the same account, date and amount, and what
  happens to the import when there is no match.

### Modified Capabilities

- `ynab-order-amount`: the amount written to YNAB comes from an order total,
  never from a line-item price, and an email with no total writes no
  transaction.

## Impact

- **On the app**: `src/lib/email.ts` (classification of Amazon email types),
  `src/lib/claude.ts` (the amount rule in the extraction prompt),
  `src/lib/order-amount.ts` (the amount check learns to prefer a total),
  `src/lib/ynab.ts` (the matching path), and
  `src/app/api/webhook/route.ts` (the new statuses and the skip path).
- **On YNAB**: one transaction changes amount (Dec 13, £12.65 → the £32.77
  order it belongs to); nine uncategorised Amazon imports from Dec 11–15 are
  categorised and given a memo. Nothing else moves.
- **On the tracker**: `mirkanu/ynab-automation#10` — the claim on this work.
- **Not affected**: the inbound path, the Cloudflare Worker, the retry worker,
  the order-number de-duplication, the Gmail filters, and every transaction
  already recorded.
