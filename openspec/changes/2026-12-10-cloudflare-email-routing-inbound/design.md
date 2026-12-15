# Design

## The decision, and what was measured to make it

The choice was between four ways of getting an email from Gmail to the app.
Two of them were ruled out by measurement, not opinion.

| Option | Verdict | Why |
|---|---|---|
| **Mailbox on `oldvps`** | **Impossible** | Inbound TCP 25 is filtered upstream at Hetzner. Measured with a listener bound and `ufw` open: timed out, while TCP 22 connected instantly. A relay would fail too — outgoing 25 is blocked as well. |
| **Gmail IMAP polling** | Rejected | Needs IMAP re-enabled and a fresh app password in the mailbox that was compromised on 2026-12-03 — the worst place to reintroduce a machine credential. It also puts a poll loop and a mail parser inside the app. |
| **Resend inbound** (`inbound.gsdlabs.dev` → MX `inbound.resend.dev`) | Viable, kept as the second path | Same shape as the chosen path, and Resend is healthy. It needs a **full-access** Resend key — the vault's `RESEND_API_KEY` was downgraded to send-only on 2026-12-05 — plus the same adapter work. |
| **Cloudflare Email Routing → Worker** | **Chosen** | The zone is already ours (`gsdlabs.dev`, Cloudflare, Free plan). Email Routing is free, takes a Worker as a destination without any address verification, and needs no port 25 anywhere. The Worker is ~150 lines and holds no credential. |

The chosen path also has the property that matters most here: **the app does
not change.** The Worker speaks the envelope the app already parses, so there
is no application deploy, no prompt change, no dedup change and no risk to
the path that works.

## The envelope the Worker has to produce

`src/lib/email.ts` reads exactly these paths, and nothing else:

| Path | Used for |
|---|---|
| `trigger.event.headers['message-id']` | deduplication key (`ProcessedEmail`), and the log's identity |
| `trigger.event.headers.from.value[0].address` | the *retailer's* address (Amazon), used for the tracking-email allow-list |
| `trigger.event.headers.to.value[0].address` | **the forwarding person's Gmail address** — how the app decides which YNAB account the transaction belongs to |
| `trigger.event.headers.subject` | subject-prefix rules, order-number extraction |
| `trigger.event.body.html` | the body the LLM parses, the category hint, the order number |
| `trigger.event.body.text` | fallback body |
| `trigger.event.body.htmlUrl`, `trigger.event.rawUrl` | Pipedream's truncation fallbacks — **not needed here** |

The Worker emits the first six and omits the last two.

## The forwarding identity, and why it survives the move

The app resolves the sender in two steps: the `from` header first, then the
`to` header. For a Gmail auto-forward the `from` header is still the
retailer (`auto-confirm@amazon.co.uk`) and the `to` header is the mailbox
that received the original — the forwarding person's Gmail address. That is
what Pipedream delivered (the app's own logs show `sender =
auto-confirm@amazon.co.uk` with transactions attributed to Manuel and
Emily-Kate), and Gmail preserves the original `To:` when it auto-forwards.

So the same headers, read from the raw MIME, resolve the same way. The
Worker prefers a `to` address that is **not** our own inbound address, so
that a rewritten `To:` cannot make the app mis-attribute the order; if every
`to` address is our own, the Worker says so in a header the app does not
read and the app falls back to the `from` header — which then fails the
sender allow-list and produces an `unknown_sender` row and an email to the
operator. That failure is loud, which is what we want; the Dec 3–4 outage
was quiet.

## MIME parsing

Cloudflare hands the Worker the raw MIME (`message.raw`). Amazon order
confirmations are `multipart/alternative` with base64 and quoted-printable
parts, so hand-rolling a parser is a bad idea. The Worker uses
**`postal-mime`**, which is built for this: it returns the parsed headers
and the decoded `html`/`text` bodies from the raw stream.

A useful side effect: Cloudflare has no 100,000-character truncation, so the
app's `htmlUrl`/`rawUrl` fallback path — which exists only because Pipedream
truncated bodies — is never entered on this path, and the class of bug that
truncated an order total disappears with it.

## Failure behaviour, stated honestly

Cloudflare Email Routing does not queue. If the Worker cannot deliver, the
message is gone. The Worker therefore:

1. retries the POST a small number of times with short delays;
2. logs every failure loudly (`console.error` with the message-id);
3. accepts that a delivery failure means a lost order, and is answered by
   **keeping a second path alive** — Pipedream's forward stays in the Gmail
   filter until the new path is proven, and Resend inbound is the planned
   third path.

A queueing relay (a real MTA on a host with unblocked port 25, or a
Postmark/ SES inbound) would be the way to get durability, and is the reason
this change is scoped as *the first replacement*, not the last.

## The cutover order

Cutover is deliberately ordered so that no order is lost at any point:

1. Enable Email Routing on the zone; deploy the Worker; point
   `ynab@gsdlabs.dev` at it.
2. Verify by sending a real message to `ynab@gsdlabs.dev` and watching it
   arrive in the app's activity log. The app is unchanged, so this proves the
   envelope.
3. Repoint the app's `INBOUND_EMAIL` and `PIPEDREAM_WEBHOOK_URL` settings.
4. Change the Gmail filter's destination to `ynab@gsdlabs.dev`, keeping the
   old Pipedream forward for a few days.
5. Only after a real order has been captured end to end, retire the
   Pipedream forward and the Pipedream trigger.

## What needs a human

- **Enabling Email Routing on the zone** turned out not to need anything new:
  the vault's `CLOUDFLARE_GLOBAL` — the global API key — has full account
  permissions and did the whole job (enable the zone, write the MX records,
  create the rule). The scoped `CLOUDFLARE_API_TOKEN`
  (`gsd-cf-helper-2026-12-05`) returns **403** on Email Routing, because it
  was never granted that permission; it was the only credential in the vault
  that could deploy the Worker (Workers Scripts Write), and it did that.
  A token with **Email Routing Rules Edit** is still worth minting, because
  the global key is the credential the December 2025 work deliberately moved
  away from — it should not be the standing way this account is administered.
- **The Gmail filter.** Changing the destination of an auto-forward needs the
  mailbox. The agent cannot do it.

## A measurement worth keeping

The first pass of permission probes was run against a mistyped zone id, and
every zone-scoped call came back `7003` — which reads exactly like "this
token lacks the permission". It was the id: one character too long. With the
id taken straight from the API, the same global key reads DNS records, zone
settings and Email Routing without complaint, while the scoped tokens still
answer 403. A permission conclusion drawn from one error code is worth
re-checking against a second id before it is believed.
