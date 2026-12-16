// Corrects the Amazon transactions the app wrote wrongly in December 2026.
//
// WHY THIS EXISTS
// ---------------
// Before the change this implements, the app read the price of one item where
// an Amazon email stated a total, and wrote that as the transaction amount:
//
//   2026-12-11  -3.34  (app)   "Emily-Kate: 2 x by Amazon Super Absorbent Kitc..."
//   2026-12-11  -6.01  (import) the charge the card actually carried
//   2026-12-13 -12.65  (app)   "Emily-Kate: 4 items: Nature's Best Multi, Max ..."
//   2026-12-12 -32.77  (import) the charge the card actually carried
//
// The imports are the charges; the app's transactions are a unit price and a
// line price. The fix is the one the app now makes itself: remove the
// transaction that was written from the line price, and write the order's
// description onto the import that carries the charge.
//
// The script is safe to run twice: it only acts on transactions that still
// look the way it expects.
//
//   npx tsx scripts/fix-december-amazon-charges.ts            # report only
//   npx tsx scripts/fix-december-amazon-charges.ts --apply    # make the change
//
// DATABASE_URL must point at the app's database. The YNAB token is read from
// the app's own settings table, so it never appears on a command line.

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const BUDGET_ID_SETTING = 'YNAB_BUDGET_ID';
const TOKEN_SETTING = 'YNAB_ACCESS_TOKEN';
const API = 'https://api.youneedabudget.com/v1';

interface YnabTransaction {
  id: string;
  date: string;
  amount: number;
  account_id: string;
  account_name: string;
  payee_name: string | null;
  memo: string | null;
  category_id: string | null;
  category_name: string | null;
  import_id: string | null;
}

interface Step {
  what: string;
  transaction: YnabTransaction;
}

/** The charge the card carried, and the app's wrong transaction beside it. */
const CORRECTIONS: Array<{
  chargeDate: string;
  chargeAmountMilliunits: number;
  chargeAccount: string;
  appTransactionAmountMilliunits: number;
  appTransactionDate: string;
  subjectContains: string;
  description: string;
  why: string;
}> = [
  {
    chargeDate: '2026-12-11',
    chargeAmountMilliunits: -6010,
    chargeAccount: 'Wise (GBP)',
    appTransactionAmountMilliunits: -3340,
    appTransactionDate: '2026-12-11',
    subjectContains: 'Amazon Super Absorbent',
    description: 'Emily-Kate: 2 x by Amazon Super Absorbent Kitchen Roll - Automatically added from email',
    why:
      'the "Dispatched:" email stated £3.34 for one line of quantity two and no total; ' +
      'the card was charged £6.01 for the delivery',
  },
  {
    chargeDate: '2026-12-12',
    chargeAmountMilliunits: -32770,
    chargeAccount: 'Wise (GBP)',
    appTransactionAmountMilliunits: -12650,
    appTransactionDate: '2026-12-13',
    subjectContains: 'Nature\'s Best Multi',
    description:
      'Emily-Kate: 4 items: Nature\'s Best Multi, Max Multivit... - Automatically added from email',
    why:
      'the order confirmation (202-7135069-0155562) states a total of £32.77; the ' +
      '"Dispatched:" email the app read instead shows one line price, £12.65',
  },
];

async function ynab(method: 'GET' | 'PUT' | 'DELETE', path: string, token: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    throw new Error(`YNAB API error ${res.status} on ${method} ${path}`);
  }
  return res.json();
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');

  const budgetRow = await prisma.setting.findUnique({ where: { key: BUDGET_ID_SETTING } });
  const tokenRow = await prisma.setting.findUnique({ where: { key: TOKEN_SETTING } });
  const budgetIdValue = budgetRow?.value;
  const token = tokenRow?.value;
  if (!budgetIdValue) throw new Error(`${BUDGET_ID_SETTING} is not set`);
  if (!token) throw new Error(`${TOKEN_SETTING} is not set`);

  const all = (await ynab('GET', `/budgets/${budgetIdValue}/transactions?since_date=2026-12-01`, token)) as {
    data: { transactions: YnabTransaction[] };
  };
  const transactions = all.data.transactions;

  const describe = (t: YnabTransaction) =>
    `${t.date} ${(t.amount / 1000).toFixed(2)} ${t.account_name} ${t.import_id ? 'import' : 'app'} ` +
    `cat=${t.category_name ?? 'Uncategorized'} memo=${t.memo ?? '-'}`;

  const steps: Step[] = [];

  for (const correction of CORRECTIONS) {
    const charge = transactions.find(
      (t) =>
        t.date === correction.chargeDate &&
        t.amount === correction.chargeAmountMilliunits &&
        t.account_name === correction.chargeAccount &&
        t.import_id !== null,
    );
    const appTransaction = transactions.find(
      (t) =>
        t.date === correction.appTransactionDate &&
        t.amount === correction.appTransactionAmountMilliunits &&
        t.account_name === correction.chargeAccount &&
        t.import_id === null,
    );

    if (!charge) {
      console.log(`No import for ${correction.chargeDate} ${correction.chargeAmountMilliunits / 1000} — skipping.`);
      continue;
    }
    if (!appTransaction) {
      console.log(
        `No app-written transaction for ${correction.appTransactionDate} ` +
          `${correction.appTransactionAmountMilliunits / 1000} — already removed?`,
      );
    } else {
      console.log('');
      console.log(`${correction.chargeDate}: ${correction.why}`);
      console.log(`  import : ${describe(charge)}`);
      console.log(`  app tx : ${describe(appTransaction)}`);
      console.log(`  → write the description onto the import, remove the app's transaction`);

      steps.push({ what: 'charge', transaction: charge });
      steps.push({ what: 'app', transaction: appTransaction });
    }
  }

  const importsWithNoEmail = transactions.filter(
    (t) =>
      t.import_id !== null &&
      t.account_name === 'Wise (GBP)' &&
      t.date >= '2026-12-11' &&
      t.date <= '2026-12-15' &&
      !t.memo &&
      t.category_name === 'Uncategorized',
  );
  console.log('\nUncategorised imports on Emily-Kate\'s account, Dec 11-15, with no email to describe them:');
  for (const t of importsWithNoEmail) {
    if (steps.some((s) => s.transaction.id === t.id)) continue;
    console.log(`  ${describe(t)}`);
  }
  console.log('  (left unchanged — no forwarded email describes these)');

  if (!apply) {
    console.log('\nDry run. Nothing was changed. Run with --apply to make these changes.');
    return;
  }

  console.log('\nApplying…');
  for (const step of steps) {
    if (step.what === 'charge') {
      const correction = CORRECTIONS.find(
        (c) =>
          step.transaction.date === c.chargeDate &&
          step.transaction.amount === c.chargeAmountMilliunits,
      );
      await ynab('PUT', `/budgets/${budgetIdValue}/transactions/${step.transaction.id}`, token, {
        transaction: { memo: correction?.description },
      });
      console.log(`  described ${step.transaction.id} (${step.transaction.amount / 1000})`);
    } else {
      await ynab('DELETE', `/budgets/${budgetIdValue}/transactions/${step.transaction.id}`, token);
      console.log(`  removed ${step.transaction.id} (${step.transaction.amount / 1000})`);
    }
  }

  // The log rows of the two emails now carry the amounts the budget carries.
  for (const correction of CORRECTIONS) {
    const charge = transactions.find(
      (t) =>
        t.date === correction.chargeDate &&
        t.amount === correction.chargeAmountMilliunits &&
        t.account_name === correction.chargeAccount &&
        t.import_id !== null,
    );
    if (!charge) continue;

    // The log row is found by the email it holds, the amount it recorded and
    // the date of the order — the three together identify one order, and the
    // same item was ordered more than once in this period.
    const wanted = Math.abs(correction.appTransactionAmountMilliunits) / 1000;
    const corrected = Math.abs(correction.chargeAmountMilliunits) / 1000;
    const candidates = await prisma.activityLog.findMany({
      where: { subject: { contains: correction.subjectContains } },
      orderBy: { id: 'asc' },
    });
    const logRows = candidates.filter((row) => {
      const parse = (row.parseResult ?? {}) as Record<string, unknown>;
      const amount = parse.amount;
      if (typeof amount !== 'number') return false;
      if (parse.date !== correction.appTransactionDate) return false;
      // Either the amount the app read, or the corrected one — a previous run
      // of this script may already have written the correction.
      return Math.abs(amount) === wanted || Math.abs(amount) === corrected;
    });

    if (logRows.length === 0) {
      console.log(
        `  no log row records ${Math.abs(correction.appTransactionAmountMilliunits) / 1000} — nothing to update`,
      );
      continue;
    }

    for (const logRow of logRows) {
      const parseResult = (logRow.parseResult ?? {}) as Record<string, unknown>;
      const ynabResult = (logRow.ynabResult ?? {}) as Record<string, unknown>;

      await prisma.activityLog.update({
        where: { id: logRow.id },
        data: {
          parseResult: {
            ...parseResult,
            // The app records the amount of an order as a positive number.
            amount: Math.abs(correction.chargeAmountMilliunits) / 1000,
            amountCorrectedFrom: wanted,
          },
          ynabResult: {
            ...ynabResult,
            transactionId: charge.id,
            amount: correction.chargeAmountMilliunits,
            memo: correction.description,
            importMatch: 'matched',
          },
        },
      });

      console.log(
        `  log row ${logRow.id} (${logRow.subject}): ` +
          `${wanted} → ` +
          `${correction.chargeAmountMilliunits / 1000}, matched to import ${charge.id}`,
      );
    }
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
