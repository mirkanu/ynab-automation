import { getSetting } from '@/lib/settings';

const EUR_ACCOUNT_ID      = 'f53855ba-ce7a-46bd-beae-cb8c1035a9e5';
const WISE_INTEREST_PAYEE = '790f0d8a-8975-4e1a-8f6a-28e548ae0e52';
const WISE_PROFILE_ID     = '289679';

/** YNAB rejects a memo longer than this. */
export const RECON_MEMO_LIMIT = 200;

/**
 * The reconciliation memo is the durable record of a reconciliation. The app
 * writes it, and reads it back at the start of the next reconciliation to
 * recover the anchor (Wise EUR balance, rate and YNAB balance at that moment)
 * and the operator's note. It has to survive being read by a human in the
 * YNAB UI, so it is plain text with `key value` pairs.
 */
export interface ReconAnchor {
  date: string;        // YYYY-MM-DD
  eurAmount: number;   // Wise EUR balance at the anchor
  gbpAmount: number;   // YNAB (== Wise GBP) balance at the anchor
  rate: number;        // EUR->GBP rate implied by the anchor
}

export interface ParsedReconMemo {
  format: 'v2' | 'legacy' | 'unknown';
  date: string | null;
  gapGbp: number | null;
  fxRevalGbp: number | null;
  rateDriftGbp: number | null;
  unmatchedGbp: number | null;
  anchor: ReconAnchor | null;
  note: string | null;
}

/** A YNAB transaction in the EUR account, as far as reconciliation cares. */
export interface PeriodRow {
  id: string;
  date: string;
  gbp: number;          // amount in GBP (milliunits / 1000)
  eur: number | null;   // EUR amount from the memo, null when the memo carries none
  payee: string | null;
}

export interface Decomposition {
  gapGbp: number;
  fxRevalGbp: number | null;   // revaluation of the opening EUR balance; null with no anchor
  rateDriftGbp: number;        // transactions booked at their own day's rate
  unmatchedGbp: number;        // what is left: money on one side the other side never saw
  hasAnchor: boolean;
  pricedRowCount: number;
  unpricedRows: { date: string; gbp: number; payee: string | null }[];
}

export interface ReconciliationStatus {
  wiseEurBalance: number;
  eurGbpRate: number;
  wiseGbpEquivalent: number;      // wiseEurBalance x rate
  ynabClearedBalance: number;     // GBP
  gap: number;                    // wiseGbpEquivalent - ynabClearedBalance
  lastReconciliationDate: string | null;
  daysSinceLastRecon: number | null;
  clearedCount: number;           // transactions that will be marked reconciled
  historicalRate: number | null;
  historicalRateDate: string | null;
  fxImpactGbp: number | null;     // kept for callers: same as fxRevalGbp
  fxRevalGbp: number | null;
  rateDriftGbp: number;
  unmatchedGbp: number;
  hasAnchor: boolean;
  pricedRowCount: number;
  unpricedRows: { date: string; gbp: number; payee: string | null }[];
  periodStartDate: string | null;
  lastNote: string | null;
  lastGapGbp: number | null;
  lastUnmatchedGbp: number | null;
  accruedInterestGbp: number | null;   // informational only - never an explanation
}

export interface ReconciliationResult {
  adjustmentGbp: number;
  interestGbp: number;             // informational only
  transactionsReconciled: number;
  memo: string;
  breakdown: {
    gapGbp: number;
    fxRevalGbp: number | null;
    rateDriftGbp: number;
    unmatchedGbp: number;
  };
}

// ---------------------------------------------------------------- memo I/O

function num(value: string | undefined): number | null {
  if (value === undefined) return null;
  const cleaned = value.replace(/,/g, '').trim();
  if (cleaned === '' || cleaned === '+' || cleaned === '-') return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Matches a number with an optional sign, e.g. "-87.46" or "+34.23". */
const NUM = '([-+]?[\\d.]+)';

function rate6(value: number): string {
  return value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
}

function money(value: number): string {
  return value.toFixed(2);
}

/**
 * Reads a reconciliation memo written by this app (v2) or by an older build
 * (legacy). Both formats are readable because the anchor in the memo is the
 * only way the next reconciliation can work out what changed since.
 */
export function parseReconMemo(memo: string | null | undefined): ParsedReconMemo | null {
  if (!memo || typeof memo !== 'string') return null;
  const text = memo.trim();
  if (!text) return null;

  const empty: ParsedReconMemo = {
    format: 'unknown',
    date: null,
    gapGbp: null,
    fxRevalGbp: null,
    rateDriftGbp: null,
    unmatchedGbp: null,
    anchor: null,
    note: null,
  };

  // --- v2: "EUR recon <date> | gap <n> GBP | fx <n> drift <n> unmatched <n> | anchor <date> <eur>@<rate>=<gbp> | note: ..."
  const v2 = /^EUR recon\s+(\d{4}-\d{2}-\d{2})/i.exec(text);
  if (v2) {
    const date = v2[1];
    const gapGbp = num(new RegExp(`gap\\s+${NUM}`, 'i').exec(text)?.[1]);
    const fxRevalGbp = num(new RegExp(`\\bfx\\s+${NUM}`, 'i').exec(text)?.[1]);
    const rateDriftGbp = num(new RegExp(`\\bdrift\\s+${NUM}`, 'i').exec(text)?.[1]);
    const unmatchedGbp = num(new RegExp(`\\bunmatched\\s+${NUM}`, 'i').exec(text)?.[1]);
    const note = /note:\s*(.*)$/i.exec(text)?.[1]?.trim() || null;
    const anchorMatch = /anchor\s+(\d{4}-\d{2}-\d{2})\s+([\d.]+)@([\d.]+)=([\d.]+)/i.exec(text);
    let anchor: ReconAnchor | null = null;
    if (anchorMatch) {
      const eurAmount = num(anchorMatch[2]);
      const rate = num(anchorMatch[3]);
      const gbpAmount = num(anchorMatch[4]);
      if (eurAmount !== null && rate !== null && gbpAmount !== null) {
        anchor = { date: anchorMatch[1], eurAmount, rate, gbpAmount };
      }
    }
    return { format: 'v2', date, gapGbp, fxRevalGbp, rateDriftGbp, unmatchedGbp, anchor, note };
  }

  // --- legacy: "EUR15,560.72 to GBP12,981.53, interest 2.25%, FX impact £-376.57 (rate 0.8585->0.8343)"
  const legacy = /EUR\s*([\d.,]+)\s*to\s*GBP\s*([\d.,]+)/i.exec(text);
  if (legacy) {
    const eurAmount = num(legacy[1]);
    const gbpAmount = num(legacy[2]);
    let anchor: ReconAnchor | null = null;
    if (eurAmount !== null && gbpAmount !== null && eurAmount !== 0) {
      anchor = { date: '', eurAmount, gbpAmount, rate: gbpAmount / eurAmount };
    }
    return { ...empty, format: 'legacy', anchor };
  }

  return empty;
}

/**
 * Builds the memo for a reconciliation. It carries the gap, the breakdown, the
 * anchor the next reconciliation needs, and the operator's note.
 */
export function buildReconMemo(input: {
  date: string;
  gapGbp: number;
  fxRevalGbp: number | null;
  rateDriftGbp: number;
  unmatchedGbp: number;
  anchor: ReconAnchor | null;
  note?: string | null;
}): string {
  const parts: string[] = [
    `EUR recon ${input.date}`,
    `gap ${money(input.gapGbp)} GBP`,
  ];
  if (input.fxRevalGbp !== null) parts.push(`fx ${money(input.fxRevalGbp)}`);
  parts.push(`drift ${money(input.rateDriftGbp)}`);
  parts.push(`unmatched ${money(input.unmatchedGbp)}`);
  if (input.anchor) {
    parts.push(
      `anchor ${input.anchor.date} ${money(input.anchor.eurAmount)}@${rate6(input.anchor.rate)}=${money(input.anchor.gbpAmount)}`,
    );
  }
  let memo = parts.join(' | ');
  const note = (input.note ?? '').trim();
  if (note) {
    const withNote = `${memo} | note: ${note}`;
    if (withNote.length <= RECON_MEMO_LIMIT) {
      memo = withNote;
    } else {
      // Keep the note, drop anything that can be recomputed instead.
      const shortMemo = parts
        .filter(p => !p.startsWith('drift ') && !p.startsWith('unmatched '))
        .join(' | ');
      const room = RECON_MEMO_LIMIT - shortMemo.length - ' | note: '.length;
      if (room > 8) {
        memo = `${shortMemo} | note: ${note.slice(0, room)}`;
      }
    }
  }
  if (memo.length > RECON_MEMO_LIMIT) memo = memo.slice(0, RECON_MEMO_LIMIT - 1) + '…';
  return memo;
}

// ------------------------------------------------------------ computations

export function computeInterestGbp(
  wiseEurBalance: number,
  interestRatePct: number,
  days: number,
  eurGbpRate: number,
): number {
  const interestEur = wiseEurBalance * (interestRatePct / 100) * (days / 365);
  return Math.round(interestEur * eurGbpRate * 100) / 100;
}

/**
 * Pulls the EUR amount out of a YNAB memo. The app writes EUR amounts (and
 * the day's rate) into every Wise-sourced memo, so this is how the ledger is
 * re-valued. Returns null when the memo carries no EUR amount - which is a
 * real finding, not an edge case: a EUR charge booked as GBP loses its EUR
 * side entirely.
 */
export function parseEurAmount(memo: string | null | undefined): number | null {
  if (!memo) return null;
  const cleaned = memo.replace(/,/g, '');
  const match = /(-?\d+(?:\.\d+)?)\s*EUR\b/i.exec(cleaned) ?? /\bEUR(-?\d+(?:\.\d+)?)/i.exec(cleaned);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Splits the gap into the three parts that can actually be checked:
 *
 *   fxReval   - the opening EUR balance is worth more (or less) at today's
 *               rate than at the rate the last reconciliation used.
 *   rateDrift - each transaction in the period was booked in YNAB at the rate
 *               of its own day, while the Wise side is valued at today's rate.
 *   unmatched - money that moved on one side and never reached the other.
 *               This is the part a human has to look at.
 *
 * The three always add up to the gap, so no part can be larger than the gap
 * without the others making it visible.
 */
export function decomposeGap(input: {
  gapGbp: number;
  currentRate: number;
  anchor: { eurAmount: number; rate: number } | null;
  rows: PeriodRow[];
}): Decomposition {
  const hasAnchor = input.anchor !== null;
  const fxRevalGbp = input.anchor
    ? round2(input.anchor.eurAmount * (input.currentRate - input.anchor.rate))
    : null;

  let rateDriftGbp = 0;
  const unpricedRows: { date: string; gbp: number; payee: string | null }[] = [];
  let pricedRowCount = 0;
  for (const row of input.rows) {
    if (row.eur === null) {
      // No EUR amount: the row cannot be re-valued, so it is carried at face
      // value and listed for review instead of being silently priced.
      unpricedRows.push({ date: row.date, gbp: row.gbp, payee: row.payee });
      continue;
    }
    pricedRowCount += 1;
    rateDriftGbp += row.eur * input.currentRate - row.gbp;
  }
  rateDriftGbp = round2(rateDriftGbp);

  const unmatchedGbp = round2(input.gapGbp - (fxRevalGbp ?? 0) - rateDriftGbp);

  return {
    gapGbp: round2(input.gapGbp),
    fxRevalGbp,
    rateDriftGbp,
    unmatchedGbp,
    hasAnchor,
    pricedRowCount,
    unpricedRows,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// ------------------------------------------------------------------- fetch

async function ynabFetch(token: string, path: string, opts?: RequestInit) {
  const res = await fetch(`https://api.youneedabudget.com/v1${path}`, {
    ...opts,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(opts?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`YNAB ${opts?.method ?? 'GET'} ${path} → ${res.status}: ${text}`);
  }
  const cl = res.headers.get('content-length');
  if (res.status === 204 || cl === '0') return null;
  return res.json();
}

async function wiseFetch(wiseToken: string, path: string) {
  const res = await fetch(`https://api.wise.com${path}`, {
    headers: { 'Authorization': `Bearer ${wiseToken}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Wise GET ${path} → ${res.status}: ${text}`);
  }
  return res.json();
}

async function fetchHistoricalRate(
  wiseToken: string,
  lastReconciliationDate: string | null,
): Promise<{ rate: number; time: string } | null> {
  if (lastReconciliationDate === null) return null;
  try {
    const ratesRaw = await wiseFetch(
      wiseToken,
      `/v1/rates?source=EUR&target=GBP&time=${lastReconciliationDate}T12:00:00Z`,
    );
    const rateObj = (ratesRaw as Array<{ rate: number; time: string }>)[0];
    if (!rateObj) return null;
    return { rate: rateObj.rate, time: rateObj.time };
  } catch {
    return null;
  }
}

const RECON_PAYEES = [
  'wise interest (reconciliation)',
  'reconciliation balance adjustment',
  'reconcile adjustment (post-30 jul pair fix)',
];

export async function getReconciliationStatus(): Promise<ReconciliationStatus> {
  const ynabToken = await getSetting('YNAB_ACCESS_TOKEN');
  if (!ynabToken) throw new Error('YNAB_ACCESS_TOKEN not configured');
  const budgetId = await getSetting('YNAB_BUDGET_ID');
  if (!budgetId) throw new Error('YNAB_BUDGET_ID not configured');
  const wiseToken = process.env.WISE_API_TOKEN;
  if (!wiseToken) throw new Error('WISE_API_TOKEN env var not set');

  const [balancesRaw, ratesRaw, accountRaw, txnsRaw] = await Promise.all([
    wiseFetch(wiseToken, `/v4/profiles/${WISE_PROFILE_ID}/balances?types=STANDARD`),
    wiseFetch(wiseToken, `/v1/rates?source=EUR&target=GBP`),
    ynabFetch(ynabToken, `/budgets/${budgetId}/accounts/${EUR_ACCOUNT_ID}`),
    ynabFetch(ynabToken, `/budgets/${budgetId}/accounts/${EUR_ACCOUNT_ID}/transactions`),
  ]);

  const eurBalance = (balancesRaw as Array<{ currency: string; amount: { value: number } }>)
    .find(b => b.currency === 'EUR');
  if (!eurBalance) throw new Error('EUR balance not found in Wise response');
  const wiseEurBalance = eurBalance.amount.value;

  const rateObj = (ratesRaw as Array<{ rate: number }>)[0];
  if (!rateObj) throw new Error('EUR→GBP rate not returned by Wise');
  const eurGbpRate = rateObj.rate;

  const wiseGbpEquivalent = Math.round(wiseEurBalance * eurGbpRate * 1000) / 1000;

  const ynabAccount = (accountRaw as { data: { account: { cleared_balance: number } } }).data.account;
  const ynabClearedBalance = ynabAccount.cleared_balance / 1000;

  const gap = Math.round((wiseGbpEquivalent - ynabClearedBalance) * 100) / 100;

  interface Txn {
    id: string; date: string; cleared: string; deleted: boolean;
    payee_name: string | null; memo: string | null; amount: number;
  }
  const txns = (txnsRaw as { data: { transactions: Txn[] } }).data.transactions
    .filter(t => !t.deleted);

  const reconTxns = txns
    .filter(t => t.cleared === 'reconciled' && RECON_PAYEES.includes((t.payee_name ?? '').toLowerCase()))
    .sort((a, b) => b.date.localeCompare(a.date));

  const lastRecon = reconTxns[0] ?? null;
  const lastReconciliationDate = lastRecon?.date ?? null;
  const daysSinceLastRecon = lastReconciliationDate
    ? Math.floor((Date.now() - new Date(lastReconciliationDate).getTime()) / 86_400_000)
    : null;

  const clearedCount = txns.filter(t => t.cleared === 'cleared').length;

  // The anchor comes from the memo of the last reconciliation. That is the
  // only durable record of what the two sides looked like when they agreed.
  const parsed = parseReconMemo(lastRecon?.memo ?? null);
  let anchor: ReconAnchor | null = null;
  if (parsed?.anchor) {
    anchor = {
      date: parsed.anchor.date || lastReconciliationDate || '',
      eurAmount: parsed.anchor.eurAmount,
      gbpAmount: parsed.anchor.gbpAmount,
      rate: parsed.anchor.rate,
    };
  }

  // The period is everything booked after the anchor.
  const periodStart = anchor?.date || lastReconciliationDate || null;
  const periodRows: PeriodRow[] = periodStart
    ? txns
        .filter(t => t.date > periodStart && t.id !== lastRecon?.id)
        .map(t => ({
          id: t.id,
          date: t.date,
          gbp: t.amount / 1000,
          eur: parseEurAmount(t.memo),
          payee: t.payee_name,
        }))
    : [];

  const decomposition = decomposeGap({
    gapGbp: gap,
    currentRate: eurGbpRate,
    anchor: anchor ? { eurAmount: anchor.eurAmount, rate: anchor.rate } : null,
    rows: periodRows,
  });

  const historicalRateResult = await fetchHistoricalRate(wiseToken, lastReconciliationDate);
  const historicalRate = historicalRateResult?.rate ?? null;
  const historicalRateDate = historicalRateResult?.time ?? null;

  const accruedInterestGbp = daysSinceLastRecon !== null
    ? computeInterestGbp(wiseEurBalance, 1.8, daysSinceLastRecon, eurGbpRate)
    : null;

  return {
    wiseEurBalance,
    eurGbpRate,
    wiseGbpEquivalent,
    ynabClearedBalance,
    gap,
    lastReconciliationDate,
    daysSinceLastRecon,
    clearedCount,
    historicalRate,
    historicalRateDate,
    fxImpactGbp: decomposition.fxRevalGbp,
    fxRevalGbp: decomposition.fxRevalGbp,
    rateDriftGbp: decomposition.rateDriftGbp,
    unmatchedGbp: decomposition.unmatchedGbp,
    hasAnchor: decomposition.hasAnchor,
    pricedRowCount: decomposition.pricedRowCount,
    unpricedRows: decomposition.unpricedRows,
    periodStartDate: periodStart,
    lastNote: parsed?.note ?? null,
    lastGapGbp: parsed?.gapGbp ?? null,
    lastUnmatchedGbp: parsed?.unmatchedGbp ?? null,
    accruedInterestGbp,
  };
}

// ------------------------------------------------------------------- apply

export async function applyReconciliation(
  interestRatePct: number,
  note?: string | null,
): Promise<ReconciliationResult> {
  const ynabToken = await getSetting('YNAB_ACCESS_TOKEN');
  if (!ynabToken) throw new Error('YNAB_ACCESS_TOKEN not configured');
  const budgetId = await getSetting('YNAB_BUDGET_ID');
  if (!budgetId) throw new Error('YNAB_BUDGET_ID not configured');

  const status = await getReconciliationStatus();

  if (status.gap === 0) {
    throw new Error('No gap to reconcile — YNAB already matches Wise.');
  }

  const days = status.daysSinceLastRecon ?? 30;
  const interestGbp = computeInterestGbp(status.wiseEurBalance, interestRatePct, days, status.eurGbpRate);

  // The anchor for the NEXT reconciliation is the state we are creating now:
  // Wise's EUR balance and rate today, and the YNAB balance once the
  // adjustment below has been applied.
  const anchor: ReconAnchor = {
    date: new Date().toISOString().slice(0, 10),
    eurAmount: status.wiseEurBalance,
    gbpAmount: status.wiseGbpEquivalent,
    rate: status.eurGbpRate,
  };

  const memo = buildReconMemo({
    date: anchor.date,
    gapGbp: status.gap,
    fxRevalGbp: status.fxRevalGbp,
    rateDriftGbp: status.rateDriftGbp,
    unmatchedGbp: status.unmatchedGbp,
    anchor,
    note,
  });

  const adjustmentMilliunits = Math.round(status.gap * 1000);

  // Create reconciliation transaction
  await ynabFetch(ynabToken, `/budgets/${budgetId}/transactions`, {
    method: 'POST',
    body: JSON.stringify({
      transaction: {
        account_id: EUR_ACCOUNT_ID,
        date: anchor.date,
        amount: adjustmentMilliunits,
        payee_id: WISE_INTEREST_PAYEE,
        memo,
        cleared: 'reconciled',
        approved: true,
      },
    }),
  });

  // Mark all cleared transactions as reconciled
  interface Txn { id: string; cleared: string; deleted: boolean }
  const txnsRaw = await ynabFetch(ynabToken, `/budgets/${budgetId}/accounts/${EUR_ACCOUNT_ID}/transactions`);
  const clearedIds = (txnsRaw as { data: { transactions: Txn[] } }).data.transactions
    .filter(t => !t.deleted && t.cleared === 'cleared')
    .map(t => t.id);

  let transactionsReconciled = 0;
  if (clearedIds.length > 0) {
    await ynabFetch(ynabToken, `/budgets/${budgetId}/transactions`, {
      method: 'PATCH',
      body: JSON.stringify({
        transactions: clearedIds.map(id => ({ id, cleared: 'reconciled' })),
      }),
    });
    transactionsReconciled = clearedIds.length;
  }

  return {
    adjustmentGbp: status.gap,
    interestGbp,
    transactionsReconciled,
    memo,
    breakdown: {
      gapGbp: status.gap,
      fxRevalGbp: status.fxRevalGbp,
      rateDriftGbp: status.rateDriftGbp,
      unmatchedGbp: status.unmatchedGbp,
    },
  };
}
