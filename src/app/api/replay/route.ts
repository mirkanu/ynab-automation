import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { parseOrderEmail } from '@/lib/claude'
import { treatEmail } from '@/lib/email-treatment'
import { createYnabTransaction, getAccountName, formatMemo } from '@/lib/ynab'
import { loadConfig, getSenderByEmail, getAccountForCurrency } from '@/lib/config'
import { writeActivityLog } from '@/lib/activity-log'
import { getSetting } from '@/lib/settings'

export async function POST(req: NextRequest) {
  const { messageId, forceLive } = (await req.json()) as { messageId: string; forceLive?: boolean }
  if (!messageId) {
    return NextResponse.json({ error: 'messageId is required' }, { status: 400 })
  }

  // 1. Fetch original log entry
  const entry = await prisma.activityLog.findUnique({ where: { messageId } })
  if (!entry) {
    return NextResponse.json({ error: 'Log entry not found' }, { status: 404 })
  }
  if (!entry.rawBody) {
    return NextResponse.json(
      { error: 'Email body not available for this entry' },
      { status: 422 },
    )
  }

  // 2. Resolve sender
  const config = loadConfig()
  const senderInfo = entry.sender ? getSenderByEmail(config, entry.sender) : null
  if (!senderInfo) {
    return NextResponse.json(
      { error: 'Sender not found in current config' },
      { status: 422 },
    )
  }

  // 3. Decide whether the email is an order at all. A stored shipment notice or
  // subscription notice is not one, and replaying it must not write a
  // transaction — the same decision the inbound path makes.
  //
  // A stored body of exactly 100,000 characters is the cut-off copy the old
  // Pipedream path left behind: the pricing section sits after the cut.
  const bodyTruncated = entry.rawBody.length >= 100000
  const treatment = treatEmail({
    subject: entry.subject ?? null,
    senderEmail: entry.sender ?? null,
    html: entry.rawBody,
    bodyTruncated,
  })

  if (treatment.skip) {
    await writeActivityLog({
      messageId: `replay-${messageId}-${Date.now()}`,
      status: treatment.status,
      sender: entry.sender ?? undefined,
      subject: `REPLAY: ${entry.subject ?? ''}`,
      rawBody: entry.rawBody,
      ...(treatment.skip === 'no_total'
        ? {
            errorType: 'no_order_total',
            errorMessage: 'The Amazon email states no order total',
          }
        : {}),
    })
    return NextResponse.json(
      { success: false, skipped: treatment.skip, reason: treatment.skip },
      { status: 200 },
    )
  }

  // 4. Parse email. Use the date the email ARRIVED as the "no date in the email" fallback —
  // a replay runs long after arrival, and "today" would date the transaction wrongly.
  const referenceDate = entry.receivedAt.toISOString().split('T')[0]
  const parseResult = await parseOrderEmail(entry.rawBody, senderInfo.name, referenceDate, {
    bodyTruncated,
  })
  if (!parseResult.ok) {
    await writeActivityLog({
      messageId: `replay-${messageId}-${Date.now()}`,
      status: 'parse_error',
      sender: entry.sender ?? undefined,
      subject: `REPLAY: ${entry.subject ?? ''}`,
      rawBody: entry.rawBody,
      errorType: parseResult.reason,
      errorMessage: parseResult.detail ?? 'Claude could not re-parse this email',
    })
    return NextResponse.json(
      { error: 'Claude could not parse this email' },
      { status: 422 },
    )
  }

  const parsed = parseResult.order

  // 4. Resolve YNAB budget
  const budgetId = await getSetting('YNAB_BUDGET_ID')
  if (!budgetId) {
    return NextResponse.json(
      { error: 'YNAB_BUDGET_ID not configured' },
      { status: 500 },
    )
  }

  const accountId = getAccountForCurrency(config, senderInfo.accountId, parsed.currency)
  const testModeValue = await getSetting('TEST_MODE')
  const testMode = testModeValue === 'true' && !forceLive

  const memo = formatMemo(senderInfo.name, parsed.description, parsed.customNote)
  const accountName = await getAccountName(budgetId, accountId)

  // 5. If test mode (and not force-live), skip YNAB and log as test
  if (testMode) {
    await writeActivityLog({
      messageId: `replay-${messageId}-${Date.now()}`,
      status: 'test',
      sender: entry.sender ?? undefined,
      subject: `REPLAY: ${entry.subject ?? ''}`,
      rawBody: entry.rawBody,
      parseResult: parsed,
      ynabResult: {
        transactionId: '(test — not created)',
        amount: Math.round(parsed.amount * 1000) * -1,
        accountId,
        accountName,
        payeeName: parsed.retailer,
        memo,
        date: parsed.date,
      },
    })
    return NextResponse.json({
      success: true,
      testMode: true,
      parsed,
    })
  }

  // 6. Create YNAB transaction
  try {
    const transactionId = await createYnabTransaction({
      budgetId,
      accountId,
      amount: parsed.amount,
      description: parsed.description,
      senderName: senderInfo.name,
      payeeName: parsed.retailer,
      date: parsed.date,
      customNote: parsed.customNote,
    })

    // 7. Write activity log for replay
    await writeActivityLog({
      messageId: `replay-${messageId}-${Date.now()}`,
      status: 'success',
      sender: entry.sender ?? undefined,
      subject: `REPLAY: ${entry.subject ?? ''}`,
      rawBody: entry.rawBody,
      parseResult: parsed,
      ynabResult: {
        transactionId,
        amount: Math.round(parsed.amount * 1000) * -1,
        accountId,
        accountName,
        payeeName: parsed.retailer,
        memo,
        date: parsed.date,
      },
    })

    return NextResponse.json({
      success: true,
      transactionId,
      parsed,
    })
  } catch (e) {
    await writeActivityLog({
      messageId: `replay-${messageId}-${Date.now()}`,
      status: 'ynab_error',
      sender: entry.sender ?? undefined,
      subject: `REPLAY: ${entry.subject ?? ''}`,
      rawBody: entry.rawBody,
      parseResult: parsed,
      errorType: 'ynab_error',
      errorMessage: (e as Error).message,
    })
    return NextResponse.json(
      { error: `YNAB error: ${(e as Error).message}` },
      { status: 500 },
    )
  }
}
