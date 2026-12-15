import { describe, it, expect } from 'vitest';

import {
  RECON_MEMO_LIMIT,
  SKIP_MARKER,
  buildReconMemo,
  decomposeGap,
  parseEurAmount,
  parseReconMemo,
  type PeriodRow,
} from './ynab-eur-reconciliation';
import { PERIOD_ROWS_2026_11_07_TO_2026_12_14 } from './period-fixture';

describe('parseEurAmount', () => {
  it('reads the EUR amount and ignores the rate', () => {
    expect(parseEurAmount('-110 EUR (FX rate: 0.8332)')).toBeCloseTo(-110, 6);
    expect(parseEurAmount('880 EUR (FX rate: 0.8332)')).toBeCloseTo(880, 6);
  });

  it('reads a conversion memo', () => {
    expect(parseEurAmount('-2,985.67 EUR to 2,490.50 GBP using GSDlabs (skipped)')).toBeCloseTo(-2985.67, 6);
  });

  it('reads the legacy recon memo shape', () => {
    expect(parseEurAmount('EUR15,560.72 to GBP12,981.53, interest 2.25%')).toBeCloseTo(15560.72, 6);
  });

  it('returns null when there is no EUR amount - the EUR side of the move is lost', () => {
    expect(parseEurAmount(null)).toBeNull();
    expect(parseEurAmount('Entered automatically by YNAB')).toBeNull();
    expect(parseEurAmount('null')).toBeNull();
  });
});

describe('parseReconMemo', () => {
  it('reads a v2 memo written by this app', () => {
    const memo = 'EUR recon 2026-12-14 | gap -52.75 GBP | fx +34.23 drift +0.47 unmatched -87.46 | '
      + 'anchor 2026-11-07 15560.72@0.83425=12981.53 | note: 14 Dec eBay EUR 106.51 pending';
    const parsed = parseReconMemo(memo);
    expect(parsed?.format).toBe('v2');
    expect(parsed?.date).toBe('2026-12-14');
    expect(parsed?.gapGbp).toBeCloseTo(-52.75, 6);
    expect(parsed?.fxRevalGbp).toBeCloseTo(34.23, 6);
    expect(parsed?.rateDriftGbp).toBeCloseTo(0.47, 6);
    expect(parsed?.unmatchedGbp).toBeCloseTo(-87.46, 6);
    expect(parsed?.note).toBe('14 Dec eBay EUR 106.51 pending');
    expect(parsed?.anchor).toEqual({
      date: '2026-11-07',
      eurAmount: 15560.72,
      gbpAmount: 12981.53,
      rate: 0.83425,   // the memo stores the rate to 6 dp; that is the anchor
    });
  });

  it('reads a legacy memo and derives the rate from the two anchors', () => {
    const parsed = parseReconMemo(
      'EUR15,560.72 to GBP12,981.53, interest 2.25%, FX impact £-376.57 (rate 0.8585->0.8343)',
    );
    expect(parsed?.format).toBe('legacy');
    expect(parsed?.anchor?.eurAmount).toBeCloseTo(15560.72, 6);
    expect(parsed?.anchor?.gbpAmount).toBeCloseTo(12981.53, 6);
    expect(parsed?.anchor?.rate).toBeCloseTo(12981.53 / 15560.72, 10);
  });

  it('returns null for nothing, and an empty parse for an unrelated memo', () => {
    expect(parseReconMemo(null)).toBeNull();
    expect(parseReconMemo('')).toBeNull();
    expect(parseReconMemo('Entered automatically by YNAB')?.format).toBe('unknown');
  });
});

describe('buildReconMemo', () => {
  it('carries the gap, the breakdown and the anchor', () => {
    const memo = buildReconMemo({
      date: '2026-12-14',
      gapGbp: -52.75,
      fxRevalGbp: 34.23,
      rateDriftGbp: 0.47,
      unmatchedGbp: -87.46,
      anchor: { date: '2026-11-07', eurAmount: 15560.72, gbpAmount: 12981.53, rate: 12981.53 / 15560.72 },
      note: '14 Dec eBay EUR 106.51 pending',
    });
    expect(memo).toContain('EUR recon 2026-12-14');
    expect(memo).toContain('gap -52.75 GBP');
    expect(memo).toContain('unmatched -87.46');
    expect(memo).toContain('anchor 2026-11-07');
    expect(memo).toContain('note: 14 Dec eBay EUR 106.51 pending');
    expect(memo.length).toBeLessThanOrEqual(RECON_MEMO_LIMIT);
  });

  it('ends with the skip marker so the currency converter leaves the row alone', () => {
    const memo = buildReconMemo({
      date: '2026-12-15',
      gapGbp: 40.51,
      fxRevalGbp: 38.9,
      rateDriftGbp: -0.02,
      unmatchedGbp: 1.63,
      anchor: { date: '2026-12-15', eurAmount: 13925.4, gbpAmount: 11652.08, rate: 0.83675 },
      note: null,
    });
    expect(memo.endsWith(SKIP_MARKER)).toBe(true);
    expect(memo).toBe(
      'EUR recon 2026-12-15 | gap 40.51 GBP | fx 38.90 | drift -0.02 | unmatched 1.63'
      + ' | anchor 2026-12-15 13925.40@0.83675=11652.08 (skipped)',
    );
  });

  it('keeps the breakdown when the note does not fit, and truncates the note', () => {
    const memo = buildReconMemo({
      date: '2026-12-15',
      gapGbp: 40.51,
      fxRevalGbp: 38.9,
      rateDriftGbp: -0.02,
      unmatchedGbp: 1.63,
      anchor: { date: '2026-12-15', eurAmount: 13925.4, gbpAmount: 11652.08, rate: 0.83675 },
      note: 'x'.repeat(200),
    });
    expect(memo.length).toBeLessThanOrEqual(RECON_MEMO_LIMIT);
    expect(memo).toContain('unmatched 1.63');
    expect(memo).toContain('anchor 2026-12-15');
    expect(memo.endsWith(SKIP_MARKER)).toBe(true);
  });

  it('stays inside the memo limit with a long note', () => {
    const memo = buildReconMemo({
      date: '2026-12-14',
      gapGbp: -52.75,
      fxRevalGbp: 34.23,
      rateDriftGbp: 0.47,
      unmatchedGbp: -87.46,
      anchor: { date: '2026-11-07', eurAmount: 15560.72, gbpAmount: 12981.53, rate: 0.83425 },
      note: 'x'.repeat(300),
    });
    expect(memo.length).toBeLessThanOrEqual(RECON_MEMO_LIMIT);
  });

  it('round-trips through the parser', () => {
    const memo = buildReconMemo({
      date: '2026-12-14',
      gapGbp: -52.75,
      fxRevalGbp: 34.23,
      rateDriftGbp: 0.47,
      unmatchedGbp: -87.46,
      anchor: { date: '2026-11-07', eurAmount: 15560.72, gbpAmount: 12981.53, rate: 0.83425 },
      note: 'pending eBay',
    });
    const parsed = parseReconMemo(memo);
    expect(parsed?.gapGbp).toBeCloseTo(-52.75, 6);
    expect(parsed?.unmatchedGbp).toBeCloseTo(-87.46, 6);
    expect(parsed?.anchor?.eurAmount).toBeCloseTo(15560.72, 6);
    expect(parsed?.anchor?.rate).toBeCloseTo(0.83425, 6);
    expect(parsed?.note).toBe('pending eBay');
    expect(memo.endsWith(SKIP_MARKER)).toBe(true);
  });
});

describe('decomposeGap', () => {
  const anchor = { eurAmount: 15560.72, rate: 12981.53 / 15560.72 };
  const currentRate = 11647.90 / 13925.40;

  it('splits the live gap into revaluation, rate drift and unmatched, and they add up', () => {
    // The real case: Wise EUR 13,925.40 at 0.836450 = £11,647.90 against a YNAB
    // cleared balance of £11,700.65 -> gap -£52.75, after the 7 Nov
    // reconciliation (EUR 15,560.72 @ 0.83425 = £12,981.53).
    const rows: PeriodRow[] = PERIOD_ROWS_2026_11_07_TO_2026_12_14.map((r, i) => ({
      id: String(i),
      date: r.date,
      gbp: r.gbp,
      eur: r.eur,
      payee: null,
    }));
    const result = decomposeGap({ gapGbp: -52.75, currentRate, anchor, rows });

    expect(result.fxRevalGbp).toBeCloseTo(34.23, 1);
    expect(result.rateDriftGbp).toBeCloseTo(0.47, 1);
    expect(result.unmatchedGbp).toBeCloseTo(-87.46, 1);
    // The three parts always add up to the gap.
    expect(
      (result.fxRevalGbp ?? 0) + result.rateDriftGbp + result.unmatchedGbp,
    ).toBeCloseTo(-52.75, 6);
    // One row in the period (the 27 Nov Google One charge) was booked without
    // an EUR amount, so it cannot be re-valued and is listed instead.
    expect(result.unpricedRows).toEqual([
      { date: '2026-11-27', gbp: -9.99, payee: null },
    ]);
  });

  it('carries a row with no EUR amount at face value and lists it', () => {
    const rows: PeriodRow[] = [
      { id: '1', date: '2026-11-27', gbp: -9.99, eur: null, payee: 'Google One' },
    ];
    const result = decomposeGap({ gapGbp: -1.00, currentRate, anchor, rows });
    expect(result.rateDriftGbp).toBe(0);
    expect(result.unpricedRows).toEqual([{ date: '2026-11-27', gbp: -9.99, payee: 'Google One' }]);
    expect(result.pricedRowCount).toBe(0);
  });

  it('has no revaluation without an anchor, and says so', () => {
    const result = decomposeGap({ gapGbp: -52.75, currentRate, anchor: null, rows: [] });
    expect(result.hasAnchor).toBe(false);
    expect(result.fxRevalGbp).toBeNull();
    expect(result.unmatchedGbp).toBeCloseTo(-52.75, 6);
  });

  it('never reports an unmatched figure that contradicts the gap', () => {
    // Regression: the old model reported "£104.64 (198%) unexplained" for a
    // £52.75 gap, which is impossible. The three parts now always add up.
    const rows: PeriodRow[] = [];
    const result = decomposeGap({ gapGbp: -52.75, currentRate, anchor, rows });
    expect(
      (result.fxRevalGbp ?? 0) + result.rateDriftGbp + result.unmatchedGbp,
    ).toBeCloseTo(-52.75, 6);
  });
});
