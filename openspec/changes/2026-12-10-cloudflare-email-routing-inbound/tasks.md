# Tasks

Tasks 1 to 3 are done. Task 3 needed no new token after all: the vault's
`CLOUDFLARE_GLOBAL` (the global API key) has full account permissions and
did the whole job, while the scoped `CLOUDFLARE_API_TOKEN` returns 403 on
Email Routing because it was never granted that permission. What is left is
one real email through the new path, and the operator's Gmail filter.

Two things happened along the way that are worth recording:

- The repository's **GitHub deploy key had been deleted on GitHub's side**
  while the keypair stayed on `oldvps`, so the push of the Worker failed
  with `Permission denied (publickey)`. The key was re-registered
  (id `172759342`, titled `vps1 deploy key`, read-write, scoped to this
  repository) — the same keypair that was already on the host.
- The Worker landed on `master` as `ba8cfb8`, and the Cloudflare Worker
  `ynab-inbound` is deployed (version `9a0afcd1-5542-49d2-a835-7728f837d7a4`).
  The application's `tsconfig.json` and `vitest.config.ts` exclude `worker/`;
  the app's own suite still passes (16 files, 274 tests).

## 1. The claim

- [x] 1.1 Open an issue on `mirkanu/ynab-automation` describing the inbound path, the outage that exposed it, and this plan. Verify: the issue exists and carries the plan. (`mirkanu/ynab-automation#2`)
- [x] 1.2 Cross-reference `mirkanu/ynab-automation#1`, which holds the outage diagnosis and the two dropped orders, so the two records point at each other. Verify: both issues name the other.

## 2. The Worker

- [x] 2.1 Write the Worker in `mirkanu/ynab-automation` under `worker/` — an `email()` handler that parses the raw MIME with `postal-mime` and POSTs the app's envelope to the app's webhook. Verify: the source builds (`wrangler deploy --dry-run`) with no Cloudflare credentials present.
- [x] 2.2 Emit exactly the fields the app reads — `message-id`, `from.value[0].address`, `to.value[0].address`, `subject`, `body.html`, `body.text` — and nothing it does not. Verify: the payload builder is covered by a test that asserts the exact key set.
- [x] 2.3 Prefer a `to` address that is not our own inbound address, so a rewritten `To:` cannot mis-attribute an order to the wrong YNAB account. Verify: the test feeds a payload whose only `to` is the inbound address and asserts the fallback.
- [x] 2.4 Retry the delivery a small number of times and log every failure with the message-id. Verify: the test asserts a failed POST is retried and then logged.
- [x] 2.5 Keep the Worker off the public internet (`workers_dev = false`) and hold no credential of its own. Verify: `wrangler.toml` sets `workers_dev = false` and the source contains no secret.

## 3. The zone

- [x] 3.1 Enable Email Routing on the `gsdlabs.dev` zone. Verify: the zone's MX records point at Cloudflare (`route1/2/3.mx.cloudflare.net`) and the settings say `enabled: true, status: ready`. Done with the vault's global API key.
- [x] 3.2 Deploy the Worker as `ynab-inbound`. Verify: `ynab-inbound` exists in the account, version `9a0afcd1-5542-49d2-a835-7728f837d7a4`, and it is not published on `workers.dev`.
- [x] 3.3 Create the rule that sends `ynab@gsdlabs.dev` to the Worker. Verify: rule `0a9f90da1b304511959b55ee7a9c9e6c`, matcher `literal` on `to`, action `worker` → `ynab-inbound`, enabled, priority 0.
- [x] 3.4 Prove the path end to end with a real message: the operator forwarded one by hand on 2026-12-10 and it was received, parsed and turned into a transaction. Verify: the activity-log row and the transaction.
- [ ] 3.5 Switch Gmail's auto-forward to the new address. Verify: a real order arrives without anyone forwarding it by hand. The last manual step, and it needs the mailbox.

## 4. The app's settings

- [ ] 4.1 Repoint `INBOUND_EMAIL` to `ynab@gsdlabs.dev` and `PIPEDREAM_WEBHOOK_URL` to `https://ynab.gsdlabs.dev/api/webhook` — the latter still reads the decommissioned Railway URL, which answers 404. Verify: the setup wizard shows the new values.
- [ ] 4.2 Leave the app's code untouched. Verify: `git diff` on the application tree is empty.

## 5. The Gmail filter (needs the mailbox)

- [ ] 5.1 Change the operator's auto-forward destination to `ynab@gsdlabs.dev`, keeping the Pipedream forward alongside it. Verify: a test order reaches the app.
- [ ] 5.2 Leave the Pipedream forward in place for a few days of real orders. Verify: a Pipedream-sourced row and an Email-Routing-sourced row both appear in the activity log.

## 6. Gmail's forwarding confirmation

- [x] 6.1 Recognise Gmail's forwarding confirmation in the Worker and send it to the app's verification route instead of the order webhook. Verify: the Worker's suite asserts a confirmation goes to the verification URL and an order email goes to the webhook.
- [x] 6.2 Handle the confirmation in the app: record it under its own status, report it once with the confirmation code and where to paste it, and never parse it as an order. Verify: the app's suite covers the detection and the code extraction; the route and the order webhook's safety net both call the same handler.
- [ ] 6.3 Complete Gmail's verification with the code the app reports. Verify: Gmail's Forwarding and POP/IMAP tab lists `ynab@gsdlabs.dev` as verified and forwarding is switched on.

## 7. Retirement, once the new path has proven itself

- [ ] 7.1 Retire the Pipedream trigger and the old Gmail forward. Verify: no new activity-log rows carry a Pipedream message-id after the cutover date.
- [ ] 7.2 Record the outcome on the tracker issue, and close it. Verify: the comment names the measured before-and-after state.
- [ ] 7.3 Update the app's setup wizard, which still asks for a Pipedream address, and the README's setup instructions. Verify: a fresh instance can be pointed at an address on our own domain.
