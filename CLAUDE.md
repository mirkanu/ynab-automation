# YNAB Automation — Codebase Orientation

YNAB automation service: syncs bank transactions, handles email-based expense capture,
and provides budget reporting. Next.js API + PostgreSQL.

## Stack

| Layer | Technology |
|---|---|
| Framework | Next.js (App Router, TypeScript) |
| Database | PostgreSQL 16 |
| Email inbound | Resend inbound webhook |
| Budget API | YNAB Personal Access Token |
| Auth | Auth.js (iron-session) |

## Deployment

Migrated from Railway to Hetzner VPS on 2026-04-25. Fully self-hosted.

| | |
|---|---|
| **Host** | Self-hosted VPS |
| **App container** | `ynab-api`, port 3001 on host |
| **Database** | `ynab-db` PostgreSQL container |
| **Compose file** | Docker Compose (see hetzner-vps repo) |
| **Auto-deploy** | Claude deploys directly via SSH after each change (no GitHub Actions) |
| **Railway** | No longer used |

### Deploy command

```bash
ssh your-vps "git -C /path/to/ynab fetch origin master && git -C /path/to/ynab checkout origin/master -- . && docker compose up --build -d ynab-api"
# Then health check:
ssh your-vps "sleep 10 && curl -sf http://localhost:3001/api/webhook"
```

Note: `RAILWAY_API_TOKEN` appears in the compose env vars — verify whether it is still
referenced in application code. If not, remove it from the compose file.

## Email handling

Order emails arrive through `/api/webhook` and are parsed by an LLM. Three
things decide what happens to an email, in this order.

### 1. What kind of email is it?

`classifyAmazonEmail()` in `src/lib/email.ts` classifies an Amazon email from
its sender and subject, before the model is called:

| Class | Sender | Subject | What happens |
|---|---|---|---|
| Order confirmation | `auto-confirm@amazon.co.uk` | `Ordered: ...` | parsed; may supply an amount |
| Shipment notice | `shipment-tracking@amazon.co.uk`, `order-update@amazon.co.uk` | `Dispatched:`, `Out for delivery:`, `Delivered:`, `Arriving ...` | no transaction, no alert — logged `no_price_expected` |
| Subscription notice | `no-reply@amazon.co.uk` | any | no transaction, no alert — logged `subscription_notice` |

A shipment notice shows the price of one item in a delivery that may hold
several, and never an order total. A subscription notice announces a delivery
and its price *before* the charge is made. Neither is an order.

Anything else that comes from Amazon and states no order total also writes no
transaction — an email the app cannot read a total from is an email whose
amount would be a guess.

### 2. How much was it?

The amount is read from the total the email states (`extractOrderTotal()` in
`src/lib/order-amount.ts`):

- one `Total` line is the order total, even when the item prices do not add up
  to it (a Subscribe & Save discount);
- several `Total` lines are per item, and the order total is their sum;
- a total written in a currency the order was not read in is not used.

### 3. Is the charge already in the budget?

YNAB's bank sync imports every card and bank charge, so the order is usually
in the budget before the app has read the email. `findUnmatchedImport()` looks
for the import with the same account, amount and date; when there is one, the
email's description is written onto that import and **no second transaction is
created**. The outcome is recorded in the activity log as `importMatch`:
`matched`, `unmatched` or `mismatch`.

## Activity log statuses

`success`, `test`, `parse_error`, `ynab_error`, `unknown_sender`,
`duplicate`, `no_message_id`, `invalid_amount`, `duplicate_order`,
`no_price_expected`, `subscription_notice`, `retry_pending`,
`forwarding_verification`.

`no_price_expected` means the email was not an order and carried no total.
`subscription_notice` means it announced a subscription delivery before the
charge. Neither is an error, and neither emails the operator.

## GSD Tools

Planning files in `.planning/`. GSD tools at `/data/home/.claude/get-shit-done/bin/gsd-tools.cjs`.
