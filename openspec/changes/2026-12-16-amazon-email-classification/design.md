# Design

## Context

See `proposal.md` — Why, for the motivation. What shapes the approach here:

- The app has exactly one pre-parse rule today: `isNonPricedTrackingSubject`
  in `src/lib/email.ts`, an allow-list of four subject prefixes
  (`out for delivery:`, `delivered:`, `arriving today:`, `arriving tomorrow:`)
  scoped to the single sender `shipment-tracking@amazon.co.uk`. Everything else
  goes to the model.
- The extraction prompt (`src/lib/claude.ts`) tells the model to take "a
  total that is EXPLICITLY shown as a price/total … (e.g. `Total: £12.99`,
  `Order total`, **a line-item price**)", and to return `amount: 0` when it
  finds none. A zero or negative amount is rejected in
  `src/app/api/webhook/route.ts`, which then emails the operator "no valid
  amount found … add the transaction to YNAB manually".
- The budget holds two things per charge: YNAB's own bank import (from the
  bank's sync) and, where an email was forwarded, a transaction the app wrote.
  Some imported transactions already carry the app's memo (2026-11-24, £6.01,
  Wise GBP), so an app transaction and an import of the same amount and date
  do end up as one transaction; nothing in the app arranges that, and it only
  works when the two amounts are equal to the penny. Where they differ — the
  £12.65 against £32.77 case — two transactions remain.
- The app reads its credentials from the `Setting` table, not from the
  environment, and the YNAB API it uses is budget-scoped and rate-limited.

## Goals / Non-Goals

**Goals:**

- The amount written for an order is the amount charged.
- One charge is carried once in the budget, with the description the email
  gave it.
- Mail that is not an order costs nothing and says nothing.
- The rules are visible in the activity log, so a decision can be explained
  after the fact.

**Non-Goals:**

- Backfilling the 244 historic Amazon transactions that carry no memo. Only
  the Dec 11–15 batch is corrected; the rest is a separate piece of work.
- Changing what any non-Amazon retailer's email means, beyond preferring an
  order total over an item price.
- Changing the Gmail filters, the inbound path, the Worker, or the
  order-number de-duplication.
- Reading Amazon's account pages. There is no consumer API for a customer's
  orders or subscriptions, and scraping the site would put an Amazon
  credential in the vault for a worse answer than the bank already gives.

## Decisions

### 1. Classify the email before the model is called

The classification is a table of (sender, subject) rules, evaluated on the
original sender and subject of the message:

| Class | Sender | Subject | Outcome |
|---|---|---|---|
| Order confirmation | `auto-confirm@amazon.co.uk` | `ordered:` | parsed; may supply an amount |
| Shipment notice | `shipment-tracking@amazon.co.uk`, `order-update@amazon.co.uk` | `dispatched:`, `out for delivery:`, `delivered:`, `arriving …` | no transaction, no alert |
| Subscription notice | `no-reply@amazon.co.uk` | any | no transaction, no alert |

Every other Amazon email falls through to the amount rules, and an email with
no order total writes nothing (see decision 3). That last clause is the
catch-all: a new Amazon wording that the table has never seen still cannot
produce a guessed amount, because the amount comes from a total, not from a
price that happens to be visible.

*Alternative considered — classify by content ("does the text contain a
`Total` row?").* It works on every sample we have, and it would be
retailer-agnostic. It was rejected as the primary rule because it makes the
decision depend on the model-free reading of a template that Amazon changes
without notice, and because it cannot distinguish a shipment notice that
happens to carry a total from an order confirmation. It is used as the second
gate instead, where a failure only means "no amount", never a wrong one.

*Alternative considered — keep parsing shipment notices and discard them
afterwards.* Rejected: it spends a model call on mail that can never yield an
amount, and it puts the decision after the point where a wrong number has
already been produced.

### 2. The amount is read from the order total, deterministically

`htmlToPlainText` already turns an Amazon order confirmation into a flat
text in which the total appears as a `Total` label on one line and the amount
on the next (`Total` / `£32.77`). A small reader looks for that label and
takes the first price after it. Where the email states a total, that total is
the amount that is written; the amount the model read is recorded alongside
it, the way the ×100 correction already records what the parser returned.

*Alternative considered — ask the model for `orderTotal` and `itemPrice` as
separate fields.* Rejected: the December work already showed that the model
reports faithfully what it is shown, and that failures come from the text
being wrong or the question being ambiguous. Reading a labelled field out of
flat text is a deterministic function of the email, and it is testable
against every stored email.

*Alternative considered — leave the amount to the model and only prefer the
total afterwards.* Rejected: it keeps the amount a judgement call for no
benefit.

Where an email states no total, the existing amount rules continue to apply
(the `ynab-order-amount` spec), so a retailer whose confirmation shows one
price and no total keeps working.

### 3. No total means no transaction, and no alarm

An email that yields no order total writes nothing. The operator is not
emailed about it either: the current "add this manually" alert is right for
an order whose total went missing and wrong for a shipping notice, and the
shipment notices are the ones that arrive in bulk.

The activity log keeps the decision, under two statuses: `no_price_expected`
for a shipment notice (the status that already means this) and a new
`subscription_notice` for a pre-charge subscription notice — which does carry
prices, and which is worth telling apart from mail that carries none.

### 4. The bank import carries the charge; the email carries the description

Before the app writes a transaction, it looks for an imported transaction on
the same account, with the same amount and the same date, that is not already
matched to another transaction. If it finds one, it writes the description
onto that import (payee and memo, in the form the app already uses) and
creates nothing. If it does not, it creates the transaction as it does today.

This is the same shape as the existing Wise reconciliation tooling
(`src/lib/ynab-eur-reconciliation.ts`, which already pairs an email-derived
transaction with a bank row); what is new is that the pairing happens before
the transaction is written, so no second transaction is created to be paired
afterwards.

*Alternative considered — create the transaction and let YNAB match it.*
This is what happens today, and it works when the amounts are equal to the
penny. It fails in exactly the case this change is about: the app's amount
was a line price, so nothing matched and two transactions remained. Reading
the total first makes the amounts equal, so the two approaches would now
converge — but doing the pairing deliberately means the app knows whether it
matched, can record it, and does not depend on YNAB's own matching rules.

*Alternative considered — let the bank import be the only source and drop the
email path for Amazon.* Rejected: the import carries no description, and 244
Amazon transactions in the budget have no memo because of it.

### 5. The date comes from the email, and the account from the forwarder

Unchanged. The order confirmation states the delivery date, and the
forwarder's address decides whose budget and whose account the transaction
belongs to. The classification does not change the attribution rules.

## Risks / Trade-offs

- **An order confirmation without a `Total` row** → the reader finds
  nothing and the email falls back to the existing amount rules. Mitigation:
  the reader is run against every stored order email before it ships, and
  the count of order confirmations that yield no total is reported.
- **The `Total` label is followed by something that is not a price** → the
  reader takes the first price-shaped token after the label and ignores the
  rest of the block. Mitigation: unit tests over the stored emails.
- **Two identical charges on one account on one day** → the wrong import is
  matched. Mitigation: only unmatched imports are candidates, the oldest is
  taken, and the pairing is recorded in the activity log.
- **Editing an imported transaction may leave it in YNAB's "to review" list**
  → the operator sees an import that still wants review. Mitigation: this is
  verified on one live transaction before the matching is deployed; if
  YNAB's behaviour is not what is expected, the fallback is to create the
  transaction and let YNAB match it as it does today.
- **Amazon changes its wording** → a new subject would fall through the
  table, and the catch-all (no total, no transaction) means it produces
  nothing rather than something wrong. Mitigation: the log shows every
  skipped email with its subject, so a new wording is visible.
- **Reading the total removes the model's contribution to the amount** → for
  a confirmation whose total row is present but wrong, the app now believes
  the email where before it believed the model. Mitigation: the total is
  compared with the amount the model read; a disagreement is logged, and the
  email's total wins.
- **The historic backlog is untouched** → the budget still holds 244 Amazon
  transactions with no memo. Accepted for this change; the December batch is
  corrected and the rest is separate work.

## Migration Plan

1. **Ship the classification first.** It writes nothing to the budget, so it
   can be deployed alone. The effect is that shipment notices and
   subscription notices stop producing transactions and stop producing
   alerts, and the model is called less often.
2. **Ship the total reader and the matching.** The reader changes the amount
   for order confirmations; the matching changes where the description lands.
   The two ship together, because the matching only succeeds when the amount
   is the total.
3. **Correct the December batch.** The app-written transaction of £12.65 for
   the £32.77 order is removed, the £32.77 import is given the description,
   and the uncategorised Amazon imports from Dec 11–15 are categorised and
   given a memo.
4. **Verify on the next real delivery.** Emily-Kate's Breathe Right
   subscription (1 unit every 3 weeks, £12.53) arrives on Dec 21, and the
   order confirmation for it reaches the app through the `auto-confirm` filter
   a few days before. Watching that one order end to end is the acceptance
   test: the amount written is the amount charged, there is one transaction,
   and it carries a memo.

Rollback is a redeploy of the previous code: the app is deployed by checking
out `master` on the host and rebuilding the container, and neither the
classification nor the matching changes any stored data.

## Measurements

Taken over every stored email with `scripts/measure-order-totals.ts`, on
2026-12-16: **339** emails with a body — 197 Amazon order confirmations, 105
Amazon shipment notices, 36 other retailers' mail, 1 Amazon email of another
kind.

| Question | Answer |
|---|---|
| Order confirmations with no total | **32 of 197** — and every one of them is a body the old Pipedream path cut at 100,000 characters. **No complete order confirmation lacks a total.** |
| Shipment notices with no total | 24 of 105; the 81 that have one are the older template's per-item totals |
| Emails whose recorded amount differs from the email's total | **2** — both currency-converted orders (a pound item price, a euro total), where the currency rule leaves the model's amount alone |
| Emails the "first total" rule would have got wrong | 2 (the 2026-08-23 and 2026-11-11 orders, whose totals are per item and add up) — the sum rule gets them right |

So the "no total means no transaction" rule cannot lose a real order: every
complete order confirmation states a total.

## Verification

Run against the live app on 2026-12-16, with the four real Amazon emails
posted to the webhook:

| Email | What the app did |
|---|---|
| `Ordered: ‘Nature's Best Multi...' and 3 more items` (Dec 12) | parsed with **£32.77** — the order total, not the £12.65 line price — and skipped as a duplicate order, because that order was already recorded |
| `Reminder about your upcoming Subscribe & Save delivery and charge` | `subscription_notice` — no transaction, no alert |
| `Dispatched: ‘Breathe Right, Original...’` | `no_price_expected` — no transaction, no alert |
| `Out for delivery: ‘Breathe Right, Original...' and 2 more items` | `no_price_expected` — no transaction, no alert |

The budget held **3,312 transactions and the same total before and after**, and
no notification was sent to the operator.

The live check on Emily-Kate's Breathe Right delivery (due Dec 21) has not
happened yet: the reminders so far have announced deliveries that the card
has not yet been charged for. When that order arrives, the check is that the
transaction written is the amount the card was charged, and that the budget
holds one transaction carrying a memo.

## Open Questions

- Does Amazon send an order confirmation for **every** Subscribe & Save
  shipment, including a single-item delivery? The Breathe Right shipments of
  Nov 18 and Nov 27 have no confirmation in Emily-Kate's mailbox, but the
  Dec 21 delivery will answer it. If the answer is no, then for single-item
  deliveries the email carries no total, and the charge is described by the
  reminder and paid for by the bank import — which the specs already allow,
  so no spec or design change would be needed.
- Whether Amazon's reminders list every subscription or only the ones in the
  next delivery. This only matters for a future "subscription schedule"
  feature, which is out of scope here.
