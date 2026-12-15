# Proposal

## Why

The YNAB app takes order confirmations from a Gmail auto-forward and writes
YNAB transactions. That forward has exactly one destination, and it is
Pipedream:

```
Gmail filter  →  empk1lk0u08wjyn@upload.pipedream.net  →  Pipedream  →  POST /api/webhook
```

Pipedream took its whole service offline at **2026-12-04 17:27 UTC** while
responding to a breach of its own, and the app has processed nothing since
the last email that arrived two and a half hours before that. Their status
page on 2026-12-09 estimated Connect back by 5pm PST on 2026-12-11 and
Workflows — the part that actually emits to a webhook — to be announced
separately. The pipeline's availability is now a third party's outage
schedule, and that third party holds the mailbox that every order email
passes through.

The obvious self-hosted alternative is not available. Measured on 2026-12-10
against `oldvps` (`37.27.212.18`):

| Probe | Result |
|---|---|
| TCP 22 (control) | connected |
| TCP 25 with a listener bound and `ufw` open | timed out |

Inbound SMTP is filtered **upstream at Hetzner**, not by our firewall, so a
mailbox on that host cannot receive mail at all. (Hetzner also blocks
outgoing 25, so a relay would fail as well.)

What the app actually needs is not a mailbox. It needs one thing: a way for
an email addressed to us to arrive at an HTTP endpoint we control. Nothing
reads, stores or displays that mail — the full body of every email is
already kept in the app's own activity log, and Gmail keeps the original.

## What Changes

- **A new inbound path on our own domain.** `ynab@gsdlabs.dev` is served by
  **Cloudflare Email Routing**; a **Cloudflare Worker** receives the message
  and POSTs it to the app's existing `https://ynab.gsdlabs.dev/api/webhook`.
  No port 25, no mail server, no storage, no patching, no third-party
  mailbox holding order data.
- **No change to the app.** The Worker speaks the envelope the app already
  parses (`trigger.event.headers.*`, `trigger.event.body.html`), so the
  application code, its prompt, its deduplication and its retry worker are
  untouched. The Worker's source lives beside the app it serves, in
  `mirkanu/ynab-automation` under `worker/`.
- **The Gmail filter moves last, not first.** The old Pipedream forward stays
  in place until a real order has been captured end to end through the new
  path, and Pipedream stays reachable as a fallback until then.
- **The app's own settings stop pointing at a dead host.**
  `PIPEDREAM_WEBHOOK_URL` still reads
  `https://ynab-test-production.up.railway.app/api/webhook` — the
  decommissioned Railway deployment, which answers 404 — and it is the value
  an operator copies when rebuilding a trigger. Both it and `INBOUND_EMAIL`
  are repointed at the new address at cutover.

## Capabilities

### New Capabilities

- `ynab-email-inbound`: how an order confirmation reaches the app — the
  address it is sent to, who receives it, what shape it takes on the way in,
  and what has to be true before the old path may be retired.

### Modified Capabilities

None. No application code, compose service, database row or container changes.

## Impact

- **On Cloudflare**: Email Routing enabled on the `gsdlabs.dev` zone (the
  zone has no MX, SPF or DMARC today, so nothing else is disturbed), one
  Worker script deployed, one custom address (`ynab@gsdlabs.dev`) pointed at
  it, and the MX records Cloudflare writes for the zone.
- **On GitHub**: one new directory in `mirkanu/ynab-automation` (`worker/`),
  with its own `wrangler.toml` and lockfile.
- **On the tracker**: `mirkanu/ynab-automation#2`, the claim on this work.
- **On Gmail**: the operator's filter changes its destination address — the
  one step here that needs the mailbox, and the one step an agent cannot do.
- **Not affected**: the app, the database, the YNAB budget, and every
  transaction already recorded.
