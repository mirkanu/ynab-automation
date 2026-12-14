import { NextRequest, NextResponse } from 'next/server';
import { getAdminSession } from '@/lib/admin-session';
import { getReconciliationStatus, applyReconciliation } from '@/lib/ynab-eur-reconciliation';
import { saveSettings } from '@/lib/settings';

// GET → fetch current balances and gap (no mutations)
export async function GET(_req: NextRequest) {
  const session = await getAdminSession();
  if (!session.isLoggedIn) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const status = await getReconciliationStatus();
    return NextResponse.json(status);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// POST { interestRate?: number, note?: string } → apply reconciliation
//
// The gap is no longer gated behind a band check: a gap of any size can be
// reconciled, and the memo records the gap and its breakdown so the next
// reconciliation can see what was left unexplained.
export async function POST(req: NextRequest) {
  const session = await getAdminSession();
  if (!session.isLoggedIn) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let interestRate = 1.8;
  let note: string | null = null;

  try {
    const body = await req.json() as { interestRate?: unknown; note?: unknown };
    if (body.interestRate !== undefined) {
      if (typeof body.interestRate !== 'number' || body.interestRate < 0 || body.interestRate > 100) {
        return NextResponse.json({ error: 'interestRate must be a number between 0 and 100' }, { status: 400 });
      }
      interestRate = body.interestRate;
    }
    if (body.note !== undefined && body.note !== null) {
      if (typeof body.note !== 'string') {
        return NextResponse.json({ error: 'note must be a string' }, { status: 400 });
      }
      note = body.note.trim().slice(0, 120);
    }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  try {
    const result = await applyReconciliation(interestRate, note);

    await saveSettings({
      LAST_RUN_RECONCILIATION: JSON.stringify({
        runAt: new Date().toISOString(),
        gapAmount: result.adjustmentGbp,
        status: 'success',
      }),
      // The full record, so the app can show the last run's breakdown even if
      // the memo had to be trimmed to fit YNAB's limit.
      LAST_EUR_RECONCILIATION: JSON.stringify({
        runAt: new Date().toISOString(),
        gapGbp: result.breakdown.gapGbp,
        fxRevalGbp: result.breakdown.fxRevalGbp,
        rateDriftGbp: result.breakdown.rateDriftGbp,
        unmatchedGbp: result.breakdown.unmatchedGbp,
        transactionsReconciled: result.transactionsReconciled,
        note,
        memo: result.memo,
      }),
    });

    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    // persist failure so dashboard reflects the error rather than last success
    await saveSettings({
      LAST_RUN_RECONCILIATION: JSON.stringify({
        runAt: new Date().toISOString(),
        status: 'error',
        gapAmount: null,
      }),
    }).catch(() => {});   // best-effort — don't mask original error
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
