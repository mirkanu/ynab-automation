# Email handling

How an email becomes a transaction, and why some emails become nothing.

The short version is in `CLAUDE.md`. This page is the detail.

## The three questions

Every email that reaches `/api/webhook` is answered in this order.

### 1. Is this an order?

`classifyAmazonEmail()` (`src/lib/email.ts`) classifies an Amazon email from
the sender that sent it and the subject it carries. A forwarded email keeps
Amazon's own `From:` and `Subject:` — Gmail adds an `Fwd:` prefix when a
person forwards a message by hand, and that prefix comes off before anything
is matched against the subject.

| Class | Sender | Subject | Outcome |
|---|---|---|---|
| Order confirmation | `auto-confirm@amazon.co.uk` | `Ordered: ...` | parsed; may supply an amount |
| Shipment notice | `shipment-tracking@amazon.co.uk`, `order-update@amazon.co.uk` | `Dispatched:`, `Out for delivery:`, `Delivered:`, `Arriving ...` | no transaction, no alert — logged `no_price_expected` |
| Subscription notice | `no-reply@amazon.co.uk` | any | no transaction, no alert — logged `subscription_notice` |

**Why a shipment notice is not an order.** A Subscribe & Save delivery is a
bundle: the "Dispatched: 2 'by Amazon Super Absorbent...'" email of
2026-12-11 shows £3.34 for one line, quantity two, and no total anywhere in
the email — while the card was charged £6.01 for the delivery. Reading the
line price wrote a number that was never charged.

**Why a subscription notice is not an order.** The "Reminder about your
upcoming Subscribe & Save delivery and charge" email states the unit price of
each subscription and the date it will be charged, before the charge is made.
It can also state a price *change* — the 2026-12-12 one announced £9.97
becoming £12.53, every three weeks. A transaction written from it would be
for a charge that has not happened, at a price that may not be the one
charged.

**The catch-all.** An email from Amazon that states no order total writes no
transaction, whatever its subject. The table above is a maintenance list of
the wording Amazon uses today; the catch-all is what makes an unknown wording
harmless rather than expensive.

A body the old Pipedream path cut short at 100,000 characters is exempt: that
email does state a total, the copy of it here does not, and the app has
already tried to fetch the whole body.

### 2. How much was it?

The amount is read from the email, not judged. `extractOrderTotal()`
(`src/lib/order-amount.ts`) finds the `Total` labels in the plain text and
reads the amounts next to them.

Two Amazon templates, two shapes:

- The **older** confirmation repeats a `Total` after every item — `£20.00
  Total £20.00`, then `£3.42 Total £3.42`. The order total there is their
  sum: £23.42, which is what the card was charged.
- The **newer** confirmation states one total for the whole order, after the
  item prices. That total is the order total even when it is not their sum —
  a Subscribe & Save discount makes it smaller (four items at £5.15, £12.65,
  £4.05 and £12.65 came to £32.77).

So: one total is the order total, several totals are per item and add up.

A total written in a different currency from the one the order was read in is
not used. A currency-converted order shows its item price in pounds and its
total in euros, with the exchange rate underneath; the model's amount stands
in that case.

Where the email states a total, that total is the amount that is written, and
the amount the model read is recorded alongside it (`amountCorrectedFrom`).

### 3. Is the charge already in the budget?

YNAB's bank sync imports every card and bank charge, so the order is usually
in the budget before the app has read the email about it.

`findUnmatchedImport()` (`src/lib/ynab.ts`) looks for an import with the same
account, the same amount to the penny and the same date, that is not already
matched to another transaction. When it finds one, the email's description is
written onto that import and **no second transaction is created** — one
charge, carried once, and carrying what was bought.

The outcome is recorded in the activity log as `importMatch`:

| Value | Meaning |
|---|---|
| `matched` | the description was written onto the bank import |
| `unmatched` | no import for this charge; the app created the transaction |
| `mismatch` | an import for that account and date, at another amount |

## The activity log

| Status | Meaning |
|---|---|
| `success` | a transaction was written, or written onto a bank import |
| `no_price_expected` | the email was not an order and carried no total — a shipment notice, or an Amazon email with no total |
| `subscription_notice` | the email announced a subscription delivery before the charge |
| `invalid_amount` | the email was parsed but yielded no usable amount |
| `duplicate_order` | an order with the same order number was already recorded |
| `parse_error` / `ynab_error` | the provider or YNAB failed |
| `retry_pending` | the provider's plan was exhausted; the email is queued |
| `forwarding_verification` | Gmail's confirmation of a forwarding address |
| `unknown_sender` | the forwarding address is not configured |
| `duplicate` / `no_message_id` / `test` | the message was already handled, had no id, or was a test |

`no_price_expected` and `subscription_notice` are not errors. Neither emails
the operator: the charge the bank imported is the record of what was spent.

## Measuring it

`scripts/measure-order-totals.ts` runs the total reader over every email in
`ActivityLog` and reports how many state a total, how many do not, and where
the amount the app recorded differs from the total the email states.

```bash
DATABASE_URL=... npx tsx scripts/measure-order-totals.ts
```

The last run (2026-12-16, 339 stored emails): 197 Amazon order confirmations,
**32 of them without a total — every one a body the old Pipedream path cut
short**, so no complete order confirmation lacks a total. Two emails record an
amount that differs from the email's total; both are currency-converted
orders, where the currency rule leaves the model's amount alone.
