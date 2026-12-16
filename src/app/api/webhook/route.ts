import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import {
  extractMessageId,
  extractOriginalSender,
  extractOriginalRecipient,
  extractCategoryHint,
  extractOrderNumber,
  isNonPricedTrackingSubject,
  extractHtmlFromRawMime,
  classifyAmazonEmail,
  isAmazonSender,
} from '@/lib/email';
import { parseOrderEmail } from '@/lib/claude';
import { htmlToPlainText } from '@/lib/html-text';
import { extractOrderTotal } from '@/lib/order-amount';
import {
  createYnabTransaction,
  findUnmatchedImport,
  updateYnabTransaction,
  getAccountName,
  formatMemo,
} from '@/lib/ynab';
import { sendErrorNotification } from '@/lib/notify';
import { loadConfig, getSenderByEmail, notificationSuffix } from '@/lib/config';
import { writeActivityLog } from '@/lib/activity-log';
import { getSetting } from '@/lib/settings';
import { isForwardingConfirmation } from '@/lib/forwarding-verification';
import { handleForwardingConfirmation } from '@/lib/forwarding-confirmation';
import {
  FIRST_RETRY_DELAY_MS,
  loadCurrencyRules,
  resolveAccountId,
  resolveCategory,
} from '@/lib/order-processing';

export async function GET() {
  return NextResponse.json({ status: 'ok' });
}

// The length at which the old Pipedream path cut an email body short. A body of
// exactly this length is a truncated copy: the pricing section sits after the
// cut, so the copy does not contain the total the email states.
const TRUNCATED_BODY_LENGTH = 100000;

export async function POST(req: NextRequest) {
  try {
    const config = loadConfig();
    const body = await req.json();
    const subject = body?.trigger?.event?.headers?.subject ?? null;
    const originalHtml = body?.trigger?.event?.body?.html ?? '';
    const htmlUrl = body?.trigger?.event?.body?.htmlUrl ?? '';
    const text = body?.trigger?.event?.body?.text ?? '';
    const rawUrl = body?.trigger?.event?.rawUrl ?? '';

    // Debug logging for Gmail forwarding emails
    if (originalHtml === '' && text === '' && rawUrl === '') {
      console.warn('Email has no html, text, or rawUrl:', { messageId: extractMessageId(body), subject });
    }

    // Step 1: Extract message ID
    const messageId = extractMessageId(body);
    if (!messageId) {
      console.warn('Webhook received email with no message ID — skipping');
      await writeActivityLog({
        messageId: `no-id-${Date.now()}`,
        status: 'no_message_id',
      });
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // Step 2: Deduplicate
    const existing = await prisma.processedEmail.findUnique({
      where: { messageId },
    });
    if (existing) {
      console.log('Duplicate email skipped:', messageId);
      await writeActivityLog({
        messageId,
        status: 'duplicate',
        sender: extractOriginalSender(body) ?? undefined,
      });
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // Step 2b: Resolve full HTML — Pipedream truncates the inline `html` field at exactly
    // 100,000 characters. When that happens, fetch the untruncated body from `htmlUrl` (an
    // S3 URL Pipedream also provides) so Claude parsing and the stored activity-log rawBody
    // see the complete email, not a cut-off fragment (root cause of undercounted multi-item
    // order totals — the real total often appears after the truncation point). Falls back to
    // the original (possibly truncated) inline html on any fetch failure; never throws, never
    // blocks webhook processing.
    let html = originalHtml;
    if (originalHtml.length >= 100000 && htmlUrl) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch(htmlUrl, { signal: controller.signal });
        if (res.ok) {
          html = await res.text();
        } else {
          console.warn(
            'htmlUrl fetch returned non-2xx status, falling back to truncated inline html:',
            res.status, 'messageId:', messageId,
          );
        }
      } catch (err) {
        console.warn(
          'htmlUrl fetch failed, falling back to truncated inline html:', err, 'messageId:', messageId,
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    // Step 2c: Second-tier fallback — when htmlUrl was missing/absent OR the htmlUrl fetch
    // above failed (detectable because `html` still equals the untouched truncated
    // `originalHtml`), fetch the raw MIME email from `rawUrl` (an S3 link Pipedream also
    // provides) and parse it to recover the full body. Covers manually-forwarded emails
    // where Pipedream never populates htmlUrl at all (root cause of ActivityLog id 169 —
    // a truncated fragment with no price in it, misparsed as amount 0). Never throws;
    // falls back to whatever `html` already holds on any failure.
    if (originalHtml.length >= 100000 && html === originalHtml && rawUrl) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch(rawUrl, { signal: controller.signal });
        if (res.ok) {
          const rawMime = await res.text();
          const parsedHtml = await extractHtmlFromRawMime(rawMime);
          if (parsedHtml) {
            html = parsedHtml;
            console.log('rawUrl MIME fallback succeeded, using parsed body:', 'messageId:', messageId);
          } else {
            console.warn(
              'rawUrl MIME parse returned no usable content, falling back to truncated inline html:',
              'messageId:', messageId,
            );
          }
        } else {
          console.warn(
            'rawUrl fetch returned non-2xx status, falling back to truncated inline html:',
            res.status, 'messageId:', messageId,
          );
        }
      } catch (err) {
        console.warn(
          'rawUrl fetch/parse failed, falling back to truncated inline html:', err, 'messageId:', messageId,
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    // Step 3: Extract sender early (needed for notifications)
    const sender = extractOriginalSender(body);
    const senderKey = (sender ?? '').toLowerCase();

    // Step 3b: Safety net — Gmail's forwarding confirmation is not an order.
    //
    // The Cloudflare Worker recognises the confirmation and posts it to
    // /api/inbound/verification. This check is the backstop for the case
    // where one arrives on the order path anyway: it must be recorded and
    // reported as a confirmation, never parsed as an order and never raise
    // an "unprocessable order" alert.
    const confirmationBody = html || text;
    if (isForwardingConfirmation({ from: sender, subject, body: confirmationBody })) {
      console.log('Forwarding confirmation received — not an order:', messageId);
      const { code } = await handleForwardingConfirmation({
        messageId,
        sender,
        subject,
        body: confirmationBody,
        raw: html || text || null,
      });
      return NextResponse.json(
        { received: true, kind: 'forwarding_verification', code },
        { status: 200 },
      );
    }

    // Step 4: Record as processed
    console.log('Processing order email from:', sender, 'messageId:', messageId);
    try {
      await prisma.processedEmail.create({
        data: { messageId, sender: sender ?? 'unknown' },
      });
    } catch (dbErr) {
      console.error('Step 4 DB error:', dbErr);
      throw dbErr;
    }

    // Step 5: Resolve sender to display name and YNAB account ID
    // DB rules (configured via /rules UI) take precedence over env-var config
    const senderRulesRaw = await getSetting('SENDER_RULES');
    const dbSenderRules: Array<{ email: string; name: string; accountId: string }> =
      senderRulesRaw ? (JSON.parse(senderRulesRaw) as Array<{ email: string; name: string; accountId: string }>) : [];

    // Try to match 'from' header first (manual forwards)
    let dbSenderMatch = dbSenderRules.find(r => r.email.toLowerCase() === senderKey);
    let envSenderInfo = getSenderByEmail(config, senderKey);
    let senderInfo = dbSenderMatch
      ? { ...dbSenderMatch, name: dbSenderMatch.name || envSenderInfo?.name || '' }
      : envSenderInfo;

    // If no match on 'from', try 'to' header (Gmail auto-forwards)
    if (!senderInfo) {
      const recipient = extractOriginalRecipient(body);
      const recipientKey = (recipient ?? '').toLowerCase();
      if (recipientKey) {
        console.log('No sender match on from header, trying to header:', recipientKey);
        dbSenderMatch = dbSenderRules.find(r => r.email.toLowerCase() === recipientKey);
        envSenderInfo = getSenderByEmail(config, recipientKey);
        senderInfo = dbSenderMatch
          ? { ...dbSenderMatch, name: dbSenderMatch.name || envSenderInfo?.name || '' }
          : envSenderInfo;
        if (senderInfo) {
          console.log('Matched recipient to sender config:', recipientKey, '→', senderInfo.name);
        }
      }
    }

    if (!senderInfo) {
      console.warn('Unrecognised sender — no YNAB transaction created:', sender);
      console.log('Email body fields:', {
        html: !!html,
        text: !!text,
        rawUrl: !!rawUrl,
        htmlUrl: !!body?.trigger?.event?.body?.htmlUrl
      });

      // Include available content in notification
      const contentForNotification = html || text;
      const notificationHtml = contentForNotification ? `
Original email content:
<pre style="white-space: pre-wrap; font-family: monospace; font-size: 12px; background: #f5f5f5; padding: 10px; border-radius: 4px;">
${contentForNotification}
</pre>
` : rawUrl ? `<a href="${rawUrl}">View raw email</a>` : '';

      await sendErrorNotification({
        to: config.adminEmail,
        subject: 'YNAB automation: unknown sender',
        body:
          `An order confirmation email was forwarded from an unrecognised email address and could not be processed.\n\n` +
          `Sender: ${sender ?? 'unknown'}\n` +
          `Message ID: ${messageId}\n\n` +
          `Add this sender to the automation if needed.`,
        html: html || notificationHtml,
      });
      await writeActivityLog({
        messageId,
        status: 'unknown_sender',
        sender: sender ?? undefined,
        subject: subject ?? undefined,
        rawBody: html || undefined,
        errorType: 'unknown_sender',
        errorMessage: `No sender config found for: ${sender ?? 'unknown'}`,
      });
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // Step 5b: Skip non-priced delivery-status tracking updates (e.g. "Out for delivery:") before
    // spending a Claude call on them — they contain no price to extract by design, so treating
    // "nothing extracted" as parse_error fires a false "add manually" notification for an order
    // whose total was already recorded via the earlier confirmation email. Does NOT match
    // "Dispatched:" subjects, which still need Claude parsing + the existing order-number dedup.
    if (isNonPricedTrackingSubject(subject, senderKey)) {
      console.log('Skipping non-priced tracking update:', subject, 'messageId:', messageId);
      const orderNumber = extractOrderNumber(html) ?? undefined;
      await writeActivityLog({
        messageId,
        status: 'no_price_expected',
        sender: sender ?? undefined,
        subject: subject ?? undefined,
        orderNumber,
      });
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // Step 5c: Classify the Amazon email before the model is called.
    //
    // An Amazon shipment notice ("Dispatched:", "Out for delivery:", "Delivered:") shows the
    // price of one item in a delivery that may hold several, and never an order total. A
    // Subscribe & Save notice announces a delivery and its price BEFORE the charge is made.
    // Neither is an order, so neither writes a transaction, and neither wakes the operator:
    // a charge the bank has already imported is the record of what was spent.
    const amazonClass = classifyAmazonEmail(subject, senderKey);
    // The body is truncated when the inline copy is the cut-off one and fetching the
    // whole body did not replace it. A recovered body is complete however long it is.
    const bodyTruncated =
      originalHtml.length >= TRUNCATED_BODY_LENGTH && html === originalHtml;

    if (amazonClass === 'shipment_notice') {
      console.log('Skipping Amazon shipment notice:', subject, 'messageId:', messageId);
      await writeActivityLog({
        messageId,
        status: 'no_price_expected',
        sender: sender ?? undefined,
        subject: subject ?? undefined,
        orderNumber: extractOrderNumber(html) ?? undefined,
      });
      return NextResponse.json({ received: true }, { status: 200 });
    }

    if (amazonClass === 'subscription_notice') {
      console.log('Skipping Amazon subscription notice:', subject, 'messageId:', messageId);
      await writeActivityLog({
        messageId,
        status: 'subscription_notice',
        sender: sender ?? undefined,
        subject: subject ?? undefined,
      });
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // Step 5d: An Amazon email that states no order total writes no transaction.
    //
    // The catch-all for Amazon wording this table has never seen: an email the app cannot read
    // a total from is an email whose amount would be a guess. A body the old Pipedream path
    // truncated is exempt — that email does state a total, the copy of it here does not, and the
    // app has already tried to fetch the whole body.
    if (isAmazonSender(senderKey) && !bodyTruncated) {
      const emailText = htmlToPlainText(html);
      if (extractOrderTotal(emailText) === null) {
        console.log(
          'Skipping Amazon email with no order total:',
          subject,
          'messageId:',
          messageId,
        );
        await writeActivityLog({
          messageId,
          status: 'no_price_expected',
          sender: sender ?? undefined,
          subject: subject ?? undefined,
          orderNumber: extractOrderNumber(html) ?? undefined,
          errorType: 'no_order_total',
          errorMessage: 'The Amazon email states no order total',
        });
        return NextResponse.json({ received: true }, { status: 200 });
      }
    }

    // Step 6: Extract HTML body and parse with Claude
    const categoryHint = extractCategoryHint(html);
    const parseResult = await parseOrderEmail(html, senderInfo.name, undefined, {
      bodyTruncated,
    });
    if (!parseResult.ok) {
      if (parseResult.reason === 'quota_exceeded') {
        // LLM provider token plan exhausted — queue for an automatic retry instead of
        // losing the order. No admin email on this path: the admin is only told if the
        // retry ALSO fails.
        console.warn('LLM provider quota exhausted — queuing for retry:', messageId);
        await writeActivityLog({
          messageId,
          status: 'retry_pending',
          sender: sender ?? undefined,
          subject: subject ?? undefined,
          rawBody: html || undefined,
          orderNumber: extractOrderNumber(html) ?? undefined,
          retryAt: new Date(Date.now() + FIRST_RETRY_DELAY_MS),
          retryCount: 0,
          ownerName: senderInfo.name,
          ownerAccountId: senderInfo.accountId,
          errorType: 'quota_exceeded',
          errorMessage: parseResult.detail,
        });
        return NextResponse.json({ received: true, queued: true }, { status: 200 });
      }

      console.error('Claude parsing failed for messageId:', messageId);
      const appUrl = process.env.YNAB_APP_URL ?? process.env.APP_URL ?? '';
      await sendErrorNotification({
        to: config.adminEmail,
        subject: `YNAB automation: failed to parse order email${notificationSuffix(senderInfo)}`,
        body:
          `An order confirmation email forwarded by ${sender ?? 'unknown'} could not be parsed automatically. No YNAB transaction was created.\n\n` +
          `Error: Claude failed to extract order details from the email body.\n\n` +
          `Message ID: ${messageId}\n\n` +
          `View in log: ${appUrl}/logs\n\n` +
          `Please add this transaction to YNAB manually.`,
      });
      await writeActivityLog({
        messageId,
        status: 'parse_error',
        sender: sender ?? undefined,
        subject: subject ?? undefined,
        rawBody: html || undefined,
        errorType: 'parse_failed',
        errorMessage: `${parseResult.reason}: ${parseResult.detail ?? 'failed to extract order details'}`,
      });
      return NextResponse.json({ received: true }, { status: 200 });
    }

    const parsed = parseResult.order;

    // What the parser produced, for the activity log. `amountCorrectedFrom` is
    // present only when the parsed amount was wrong and the amount check in
    // lib/order-amount.ts corrected it — a decimal point the parser dropped.
    const parseResultFields = {
      retailer: parsed.retailer,
      amount: parsed.amount,
      date: parsed.date,
      currency: parsed.currency,
      description: parsed.description,
      ...(parsed.amountCorrectedFrom !== undefined
        ? { amountCorrectedFrom: parsed.amountCorrectedFrom }
        : {}),
    };

    // Step 6a: Reject unusable amounts (e.g. shipping/dispatch emails with no price shown,
    // which Claude may extract as amount: 0). Zero and NaN both pass `typeof === 'number'`
    // in parseOrderEmail's validation, so this guard catches what that check misses.
    if (!Number.isFinite(parsed.amount) || parsed.amount <= 0) {
      console.warn('Rejected parsed order — invalid amount:', parsed.amount, 'messageId:', messageId);
      const appUrl = process.env.YNAB_APP_URL ?? process.env.APP_URL ?? '';
      await sendErrorNotification({
        to: config.adminEmail,
        subject: `YNAB automation: no valid amount found${notificationSuffix(senderInfo)}`,
        body:
          `An order confirmation email forwarded by ${senderInfo.name} was parsed, but no valid ` +
          `amount could be extracted (parsed amount: ${parsed.amount}). No YNAB transaction was created.\n\n` +
          `Description: ${parsed.description}\n` +
          `Retailer: ${parsed.retailer}\n` +
          `Forwarded by: ${senderInfo.name}\n\n` +
          `This usually means the email was a shipping/dispatch notice rather than a purchase ` +
          `receipt, and had no price shown. Please check the original email and add the ` +
          `transaction to YNAB manually if needed.\n\n` +
          `Message ID: ${messageId}\n` +
          `View in log: ${appUrl}/logs`,
      });
      await writeActivityLog({
        messageId,
        status: 'invalid_amount',
        sender: sender ?? undefined,
        subject: subject ?? undefined,
        rawBody: html || undefined,
        parseResult: { ...parseResultFields },
        errorType: 'invalid_amount',
        errorMessage: `Parsed amount ${parsed.amount} is not usable (<= 0 or NaN)`,
      });
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // Step 6c: Order-number-based dedup — catches cross-email duplicates (e.g. confirmation
    // + dispatch emails for the same order) that Step 2's messageId dedup cannot catch, since
    // those emails have different Message-IDs. Only matches against a prior 'success' row, so
    // a forged/coincidental order-number match against a failed/duplicate row can never block
    // a legitimate transaction.
    const orderNumber = extractOrderNumber(html) ?? undefined;
    if (orderNumber) {
      const priorSuccess = await prisma.activityLog.findFirst({
        where: { orderNumber, status: 'success' },
      });
      if (priorSuccess) {
        console.log('Duplicate order skipped (order-number match):', orderNumber, 'messageId:', messageId);
        await writeActivityLog({
          messageId,
          status: 'duplicate_order',
          sender: sender ?? undefined,
          subject: subject ?? undefined,
          rawBody: html || undefined,
          orderNumber,
          parseResult: { ...parseResultFields },
        });
        return NextResponse.json({ received: true }, { status: 200 });
      }
    }

    // Step 6b: Resolve category hint to YNAB category ID (if hint was present)
    const budgetId = (await getSetting('YNAB_BUDGET_ID')) ?? '';
    const { categoryId, categoryName } = await resolveCategory(budgetId, categoryHint);

    // Step 7: Create YNAB transaction (or skip in test mode)
    const currencyRules = await loadCurrencyRules();
    const accountId = resolveAccountId(config, currencyRules, senderInfo.accountId, parsed.currency);
    // Read test mode from the DB setting (set via settings UI).
    const testModeValue = await getSetting('TEST_MODE');
    const testMode = testModeValue === 'true';

    const memo = formatMemo(senderInfo.name, parsed.description, parsed.customNote);
    const accountName = await getAccountName(budgetId, accountId);

    if (testMode) {
      console.log('TEST MODE — skipping YNAB transaction for', senderInfo.name);
      await writeActivityLog({
        messageId,
        status: 'test',
        sender: sender ?? undefined,
        subject: subject ?? undefined,
        rawBody: html || undefined,
        orderNumber,
        parseResult: { ...parseResultFields },
        ynabResult: {
          transactionId: '(test — not created)',
          amount: Math.round(parsed.amount * 1000) * -1,
          accountId,
          accountName,
          payeeName: parsed.retailer,
          memo,
          categoryId: categoryId ?? null,
          categoryName: categoryName ?? null,
          date: parsed.date,
        },
      });
      return NextResponse.json({ received: true, testMode: true }, { status: 200 });
    }

    try {
      // Step 7a: Look for the bank import that already carries this charge.
      //
      // YNAB's bank sync imports every card and bank charge, so the order is in the budget
      // before the app has read the email about it. When the import and the order agree on
      // the account, the amount and the date, the email's description is written onto that
      // import and no second transaction is created — one charge, carried once, and carrying
      // what was bought.
      const milliunits = Math.round(parsed.amount * 1000) * -1;
      const importLookup = await findUnmatchedImport({
        budgetId,
        accountId,
        amountMilliunits: milliunits,
        date: parsed.date,
      });

      if (importLookup.matched) {
        const matched = importLookup.matched;
        console.log(
          'Matching the order to the bank import:',
          matched.transactionId,
          'for',
          senderInfo.name,
        );
        await updateYnabTransaction({
          budgetId,
          transactionId: matched.transactionId,
          payeeName: parsed.retailer,
          memo,
          // An import that already carries a category keeps it; one without one is given the
          // category the email's hint pointed at.
          ...(matched.categoryId ? {} : { categoryId: categoryId ?? null }),
        });
        await writeActivityLog({
          messageId,
          status: 'success',
          sender: sender ?? undefined,
          subject: subject ?? undefined,
          rawBody: html || undefined,
          orderNumber,
          parseResult: { ...parseResultFields },
          ynabResult: {
            transactionId: matched.transactionId,
            amount: milliunits,
            accountId,
            accountName,
            payeeName: parsed.retailer,
            memo,
            categoryId: matched.categoryId ?? categoryId ?? null,
            categoryName: matched.categoryId ? null : categoryName ?? null,
            date: parsed.date,
            importMatch: 'matched',
          },
        });
        return NextResponse.json(
          { received: true, transactionId: matched.transactionId, matchedImport: true },
          { status: 200 },
        );
      }

      const importMatch =
        importLookup.sameDayAmounts.length > 0 ? 'mismatch' : 'unmatched';

      const transactionId = await createYnabTransaction({
        budgetId,
        accountId,
        amount: parsed.amount,
        description: parsed.description,
        senderName: senderInfo.name,
        payeeName: parsed.retailer,
        date: parsed.date,
        categoryId,
        customNote: parsed.customNote,
      });
      console.log('YNAB transaction created:', transactionId, 'for', senderInfo.name);
      await writeActivityLog({
        messageId,
        status: 'success',
        sender: sender ?? undefined,
        subject: subject ?? undefined,
        rawBody: html || undefined,
        orderNumber,
        parseResult: { ...parseResultFields },
        ynabResult: {
          transactionId,
          amount: milliunits,
          accountId,
          accountName,
          payeeName: parsed.retailer,
          memo,
          categoryId: categoryId ?? null,
          categoryName: categoryName ?? null,
          date: parsed.date,
          importMatch,
        },
      });
      return NextResponse.json({ received: true, transactionId }, { status: 200 });
    } catch (ynabErr) {
      console.error('YNAB API error:', ynabErr);
      await sendErrorNotification({
        to: config.adminEmail,
        subject: `YNAB automation: failed to create transaction${notificationSuffix(senderInfo)}`,
        body:
          `An order confirmation email forwarded by ${sender ?? 'unknown'} was parsed but the YNAB transaction could not be created.\n\n` +
          `Item: ${parsed.description}\n` +
          `Amount: £${parsed.amount.toFixed(2)}\n` +
          `Message ID: ${messageId}\n\n` +
          `Please add this transaction to YNAB manually.`,
      });
      await writeActivityLog({
        messageId,
        status: 'ynab_error',
        sender: sender ?? undefined,
        subject: subject ?? undefined,
        rawBody: html || undefined,
        parseResult: { ...parseResultFields },
        errorType: 'ynab_api_error',
        errorMessage: ynabErr instanceof Error ? ynabErr.message : String(ynabErr),
      });
      return NextResponse.json({ received: true }, { status: 200 });
    }
  } catch (error) {
    console.error('Webhook error:', error);
    return NextResponse.json({ received: true }, { status: 200 });
  }
}
