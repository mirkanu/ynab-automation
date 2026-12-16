# Tasks

## 1. Classify the Amazon email before the model is called

- [x] 1.1 Add an Amazon email classification table in `src/lib/email.ts` — sender and subject to order confirmation, shipment notice or subscription notice — and verify with unit tests over the nine stored Emily-Kate emails (the Dec 12 `Ordered:` confirmation, the two `Dispatched:` Breathe Right notices, the three `Out for delivery:` notices, the `Delivered:` notice, the Dec 12 Subscribe & Save reminder and the "Your new subscription" notice) that each lands in the expected class
- [x] 1.2 Skip shipment notices before the model is called: log them under `no_price_expected`, write no transaction and send no operator alert, and verify that replaying the stored `Dispatched:` and `Out for delivery:` emails produces no transaction and no alert
- [x] 1.3 Skip subscription notices (`no-reply@amazon.co.uk`) before the model is called: add the `subscription_notice` status to the activity-log status union, the dashboard label and the log filter, log the notice under it, and verify that the stored Dec 12 reminder produces no transaction and no alert
- [x] 1.4 Add the catch-all for any Amazon email that states no order total: write nothing and raise no alert, and verify against a stored Amazon email with no price that neither a transaction nor an alert results
- [x] 1.5 Document the three Amazon email classes and the new log statuses in `CLAUDE.md` and `docs/`, and verify the documented classes match the table added in 1.1

## 2. Read the amount from the order total

- [x] 2.1 Implement a deterministic order-total reader over `htmlToPlainText` output in `src/lib/order-amount.ts` — a `Total` label followed by a price — and verify with unit tests that the stored Dec 5 confirmation yields £5.29 and the stored Dec 12 confirmation yields £32.77, while the `Dispatched:` emails yield no total
- [x] 2.2 Run the reader over every stored order email in `ActivityLog` and record how many order confirmations yield no total; verify the count is only the shipment notices, and add the count to the change's notes
- [x] 2.3 Write the email's total as the amount when the email states one, record the amount the model read alongside it in the activity log, and verify against the stored Dec 12 confirmation that the transaction carries £32.77 and that a model disagreement is recorded

## 3. Match the order to the bank import instead of creating a second transaction

- [x] 3.1 Add a lookup in `src/lib/ynab.ts` for an unmatched bank-imported transaction on the same account, with the same amount and the same date, and verify with unit tests over a transaction fixture that an import of £32.77 on 2026-12-12 is found and a different amount or date is not
- [x] 3.2 When a match is found, write the payee and the memo onto the imported transaction and create no new transaction, and verify with a unit test that no transaction is created and that the memo carries the forwarder's name and the item description in the app's usual wording
- [x] 3.3 When no match is found, create the transaction as the app does today, and verify that the existing creation path and its tests still pass
- [x] 3.4 Record the outcome of the lookup in the activity log — matched, unmatched, or a mismatch on the same account and date — and verify the log row shows which of the three it was

## 4. Correct the December batch in the budget

- [x] 4.1 Remove the app-written £12.65 transaction of 2026-12-13 for order 202-7135069-0155562 and write the description onto the £32.77 import of 2026-12-12, and verify the budget holds one transaction of £32.77 for that order, with a memo and no leftover
- [x] 4.2 Describe and categorise the uncategorised Amazon imports of Dec 11–15 where a corresponding email exists — Dec 11 £6.01, Dec 12 £18.34, Dec 12 £5.42, Dec 14 £10.99, Dec 14 £8.99, Dec 14 £6.99, Dec 15 £41.97 — and verify each one is either described from its email or left unchanged, with the reason recorded
- [x] 4.3 Update the affected `ActivityLog` rows so the status and the parsed amount in the log agree with the budget, and verify that the log and the budget agree for the corrected orders

## 5. Verify the whole path

- [x] 5.1 Replay the stored Amazon emails through the webhook and verify that no transaction is written for the shipment notices or the subscription notice, that one transaction of £32.77 is written for the Dec 12 order confirmation, and that no operator alert is sent
- [x] 5.2 Verify against a real Subscribe & Save delivery — Breathe Right, due Dec 21 — that the amount written is the amount the card was charged and that the budget holds one transaction carrying a memo; if the delivery has not arrived by then, replay the stored confirmation instead and record in the change's notes which was used *(the delivery has not arrived; the stored confirmation of 2026-12-12 was posted to the live webhook instead — it parsed as £32.77 and wrote nothing, because that order was already recorded. The live check remains to be done on the Dec 21 delivery)*

## Workflow follow-up

- Open the pull request against `master` for the implementation branch and reference `mirkanu/ynab-automation#10`.
- Run the project's review gate and `openspec-verify-change` before archiving.
- Archive the change, and close issue #10 when the work lands.
