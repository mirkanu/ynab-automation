// Measures the order total reader over every stored email.
//
// The app keeps the raw body of every email it has ever received in
// `ActivityLog.rawBody`. This script runs the reader over all of them and
// reports, per email, whether a total was found and how it compares with the
// amount the app recorded. It is the evidence for the "no total means no
// transaction" rule: an email the reader cannot find a total in is an email
// that must not write a transaction.
//
//   npx tsx scripts/measure-order-totals.ts            # prints the report
//   npx tsx scripts/measure-order-totals.ts --json     # machine-readable
//
// DATABASE_URL must point at the app's database.
//
// A body of exactly 100,000 characters is a body the old Pipedream path
// truncated: the pricing section sits after the cut, so the email states a
// total that this copy of the email does not contain. Those are counted
// separately — they are not emails without a total.

import { PrismaClient } from '@prisma/client';
import { htmlToPlainText } from '../src/lib/html-text';
import { extractOrderTotal, extractVisibleAmounts } from '../src/lib/order-amount';

const prisma = new PrismaClient();

const TRUNCATED_LENGTH = 100000;

interface Row {
  id: number;
  receivedAt: Date;
  status: string;
  sender: string | null;
  subject: string | null;
  rawBody: string | null;
  parseResult: unknown;
}

function recordedAmount(parseResult: unknown): number | null {
  if (!parseResult || typeof parseResult !== 'object') return null;
  const amount = (parseResult as Record<string, unknown>).amount;
  return typeof amount === 'number' ? amount : null;
}

function classOf(subject: string | null, sender: string | null): string {
  // The subject is the reliable signal: the `sender` column holds the retailer's
  // address for auto-forwarded mail and the forwarder's address for manually
  // forwarded mail, so it cannot be used on its own.
  const normalised = (subject ?? '')
    .trim()
    .toLowerCase()
    .replace(/^(?:fwd|fw|re)\s*:\s*/, '');

  if (normalised.startsWith('ordered:')) return 'amazon_order_confirmation';
  if (/^(dispatched|out for delivery|delivered|arriving)/.test(normalised)) {
    return 'amazon_shipment_notice';
  }
  if (/subscribe & save|subscription/.test(normalised)) return 'amazon_subscription_notice';
  if ((sender ?? '').toLowerCase().includes('amazon')) return 'amazon_other';
  return 'other_retailer';
}

async function main(): Promise<void> {
  const rows = (await prisma.activityLog.findMany({
    where: { rawBody: { not: null } },
    select: {
      id: true,
      receivedAt: true,
      status: true,
      sender: true,
      subject: true,
      rawBody: true,
      parseResult: true,
    },
    orderBy: { id: 'asc' },
  })) as Row[];

  const report = rows.map((row) => {
    const raw = row.rawBody ?? '';
    const text = htmlToPlainText(raw);
    const total = extractOrderTotal(text);
    const recorded = recordedAmount(row.parseResult);
    return {
      id: row.id,
      receivedAt: row.receivedAt.toISOString().slice(0, 10),
      status: row.status,
      sender: row.sender,
      subject: row.subject,
      class: classOf(row.subject, row.sender),
      truncated: raw.length >= TRUNCATED_LENGTH,
      totalAmount: total?.amount ?? null,
      totalCurrency: total?.currency ?? null,
      totalCount: total?.count ?? 0,
      recorded,
      agrees:
        total !== null && recorded !== null && Math.abs(total.amount - recorded) < 0.005,
      visibleAmounts: extractVisibleAmounts(text),
    };
  });

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const byClass = new Map<string, typeof report>();
  for (const row of report) {
    const bucket = byClass.get(row.class) ?? [];
    bucket.push(row);
    byClass.set(row.class, bucket);
  }

  console.log(`Stored emails with a body: ${report.length}\n`);

  for (const [cls, bucket] of [...byClass].sort()) {
    const withTotal = bucket.filter((r) => r.totalAmount !== null);
    const conflicts = bucket.filter((r) => r.totalAmount !== null && r.recorded !== null && !r.agrees);
    const truncated = bucket.filter((r) => r.truncated).length;
    console.log(
      `${cls.padEnd(26)} ${String(bucket.length).padStart(4)} emails, ` +
        `${String(withTotal.length).padStart(4)} with a total, ` +
        `${String(truncated).padStart(4)} truncated bodies, ` +
        `${String(conflicts.length).padStart(3)} recorded != total`,
    );
  }

  const confirmations = report.filter((r) => r.class === 'amazon_order_confirmation');
  const withoutTotal = confirmations.filter((r) => r.totalAmount === null);
  const withoutTotalAndTruncated = withoutTotal.filter((r) => r.truncated);
  console.log(
    `\nAmazon order confirmations: ${confirmations.length}; ` +
      `without a total: ${withoutTotal.length} ` +
      `(${withoutTotalAndTruncated.length} of them truncated bodies, ` +
      `${withoutTotal.length - withoutTotalAndTruncated.length} complete)`,
  );

  const completeWithoutTotal = withoutTotal.filter((r) => !r.truncated);
  if (completeWithoutTotal.length > 0) {
    console.log('\nComplete order confirmations with NO total:');
    for (const row of completeWithoutTotal) {
      console.log(`  ${row.id} ${row.receivedAt} ${row.status} ${(row.subject ?? '').slice(0, 66)}`);
    }
  }

  const conflicts = report.filter((r) => r.totalAmount !== null && r.recorded !== null && !r.agrees);
  console.log(`\nEmails whose recorded amount differs from the total (${conflicts.length}):`);
  for (const row of conflicts) {
    console.log(
      `  ${row.id} ${row.receivedAt} recorded ${row.recorded} vs total ${row.totalAmount} ${row.totalCurrency ?? ''} | ${(row.subject ?? '').slice(0, 60)}`,
    );
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
