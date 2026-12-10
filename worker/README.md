# ynab-inbound — the app's new inbound path

A Cloudflare Worker that receives order confirmations for
**`ynab@gsdlabs.dev`** and hands them to the YNAB app's webhook.

It replaces the Pipedream email trigger. Pipedream took its whole service
offline on 2026-12-04 while responding to a breach of its own, and the app
processed nothing for the days that followed; see
`docs/incidents/2026-12-09-ynab-inbound-email-outage.md` in the
`box-infra` repository.

## How it fits together

```
Gmail auto-forward  →  ynab@gsdlabs.dev  →  Cloudflare Email Routing  →  this Worker
                                                                      →  POST /api/webhook  →  app
```

The app's webhook parses a Pipedream-shaped envelope. This Worker produces
exactly that envelope — `trigger.event.headers['message-id']`, `from`,
`to`, `subject`, and `body.html` / `body.text` — so **the application code
does not change**. `src/envelope.ts` documents the contract and the test
suite pins it.

The Worker holds **no credential** and **stores nothing**. The app's sender
allow-list (`SENDER_RULES`) is the gate: a message from an address that is
not a known forwarding mailbox is rejected and reported to the operator.

## Deploying

```bash
cd worker
npm install
npx wrangler deploy
```

`wrangler.toml` sets `workers_dev = false`, so the script is reachable only
through the Email Routing rule that names it.

Credentials: `wrangler` reads `CLOUDFLARE_API_TOKEN` from the environment.
On this box, read it through the vault wrapper rather than writing it down:

```bash
secret run -- npx wrangler deploy
```

A token with **Workers Scripts Write** and **Email Routing Rules Edit** is
enough. The vault's current `CLOUDFLARE_API_TOKEN` (`gsd-cf-helper-2026-12-05`)
has Workers Scripts Write but not Email Routing, so the routing rule is
created in the Cloudflare dashboard, or with a token that can.

## The steps that need a human

1. **Enable Email Routing** on the `gsdlabs.dev` zone (dashboard → Email →
   Email Routing). Cloudflare writes the MX records itself. The zone has no
   MX, SPF or DMARC today, so nothing else on the domain is disturbed.
2. **Create the custom address** `ynab@gsdlabs.dev` and point it at the
   `ynab-inbound` Worker.
3. **Change the Gmail filter** to forward to `ynab@gsdlabs.dev` — keeping the
   old Pipedream forward in place until a real order has been captured end to
   end through the new path.

## Testing it without a real order

The app's webhook is public, and the Worker's payload is the app's own
envelope, so a synthetic message can be posted straight at it:

```bash
curl -sS -X POST https://ynab.gsdlabs.dev/api/webhook \
  -H 'content-type: application/json' \
  -d '{"trigger":{"event":{"headers":{"message-id":"<test@example.com>","from":{"value":[{"address":"manuelkuhs@gmail.com"}]},"to":{"value":[{"address":"manuelkuhs@gmail.com"}]},"subject":"Ordered: Test"},"body":{"html":"<p>Total £1.00</p>","text":"Total 1.00"}}}}'
```

With the app's `TEST_MODE` setting on, this is logged as `test` and no YNAB
transaction is created.

## Development

```bash
npm test          # the envelope contract and the delivery retries
npm run typecheck
npx wrangler dev  # local dev server (no email handler outside Cloudflare)
```

The Worker is excluded from the application's `tsconfig.json` and
`vitest.config.ts`, so the app's own build and test suite are unaffected by
it. It has its own dependencies and its own lockfile.
