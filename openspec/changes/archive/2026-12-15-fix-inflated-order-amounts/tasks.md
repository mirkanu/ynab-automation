# Tasks

## 1. The claim

- [x] 1.1 Open an issue on `mirkanu/ynab-automation` describing the inflated transactions, the cause and this plan. Verify: the issue exists and carries the plan. (`mirkanu/ynab-automation#9`)
- [x] 1.2 Record what was found in the two activity-log rows and the two YNAB transactions. Verify: the rows name the two transaction ids.

## 2. The price in the text

- [x] 2.1 Find the cause: Amazon splits the price across `<sup>` elements and the tags are stripped, so `£3.34` became `£334`. Verify: the plain text of the 2026-12-11 email contains `£334` and nothing else that looks like a price.
- [x] 2.2 Put the decimal point back before the tags are stripped, for the three shapes of split price the emails use. Verify: `htmlToPlainText` returns `£3.34` for `<sup>£</sup>3<sup>34</sup>`, `£12.65` for `<sup>£12</sup><sup>65</sup>` and `£3.34` for `£3<sup>34</sup>`.
- [x] 2.3 Leave ordinary superscripts alone. Verify: `3 m<sup>2</sup>` still reads `3 m2`.
- [x] 2.4 Do not touch a price that already has its decimal point. Verify: `£3.34` stays `£3.34`.

## 3. The check on the amount

- [x] 3.1 Collect the amounts visible in the email text. Verify: `extractVisibleAmounts` finds currency amounts, grouped thousands and bare two-decimal amounts, and ignores order numbers.
- [x] 3.2 Correct a parsed amount that is exactly one hundred times a visible price. Verify: `334` against `£3.34` becomes `3.34`.
- [x] 3.3 Correct nothing else. Verify: a legitimate `£1,265.00` stays `£1,265.00`; a computed total stays as parsed; an email with no price leaves the amount alone.
- [x] 3.4 Run the check on every parse, on both providers. Verify: the parser's success path applies it.
- [x] 3.5 Record the correction in the activity log, with the original amount. Verify: the log row carries `amountCorrectedFrom`.

## 4. The evidence

- [x] 4.1 Run the check against every stored order email. Verify: with the repaired text it fires on exactly the 10 rows whose parsed amount was wrong, and on none of the other 327.
- [x] 4.2 Confirm the two inflated transactions are the only ones that reached the budget. Verify: the other eight affected emails are all `duplicate_order` rows.

## 5. The budget

- [x] 5.1 Correct the 2026-12-11 transaction to −£3.34. Verify: YNAB holds −£3.34 on `Wise (GBP)` with the memo unchanged.
- [x] 5.2 Correct the 2026-12-13 transaction to −£12.65. Verify: YNAB holds −£12.65 on `Wise (GBP)` with the memo unchanged.
- [x] 5.3 Check that no bank-imported transaction duplicates either amount. Verify: neither amount has an `import_id` counterpart.

## 6. The app

- [x] 6.1 Cover the price repair with tests. Verify: `html-text.test.ts` asserts `£3.34`, `£12.65`, `£0.05` and an untouched `m2`.
- [x] 6.2 Cover the amount check with tests. Verify: `order-amount.test.ts` covers both corrections and the four cases where nothing is corrected.
- [x] 6.3 Cover the end-to-end path. Verify: `claude.test.ts` asserts that a parser which answers `334` for an email showing `£3.34` yields `3.34`.
- [x] 6.4 Type-check and run the whole suite. Verify: `tsc --noEmit` is clean and 315 tests pass.
- [x] 6.5 Commit, push and deploy. Verify: commit `2e23591` on `master`, the container rebuilt, and `https://ynab.gsdlabs.dev/api/webhook` answers 200.
- [x] 6.6 Record the outcome on the tracker issue. Verify: the comment names the measured before-and-after state.
- [x] 6.7 Prove the fix end to end against the deployed container, not only the test suite. Verify: a synthetic order email with the price split across `<sup>` elements, posted to the live webhook with `TEST_MODE` on, is logged with `amount: 3.34` and `amount: -3340` milliunits on `Wise (GBP)`; `TEST_MODE` is set back to `false` afterwards.
- [x] 6.8 Keep the OpenSpec root with the code it describes. Verify: `openspec/` is committed in `mirkanu/ynab-automation` (commit `cd9fc01`).
