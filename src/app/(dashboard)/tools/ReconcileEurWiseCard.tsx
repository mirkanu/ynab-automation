'use client';
import { useState } from 'react';

interface UnpricedRow {
  date: string;
  gbp: number;
  payee: string | null;
}

interface ReconciliationStatus {
  wiseEurBalance:         number;
  eurGbpRate:             number;
  wiseGbpEquivalent:      number;
  ynabClearedBalance:     number;
  gap:                    number;
  lastReconciliationDate: string | null;
  daysSinceLastRecon:     number | null;
  clearedCount:           number;
  historicalRate:         number | null;
  historicalRateDate:     string | null;
  fxRevalGbp:             number | null;
  rateDriftGbp:           number;
  unmatchedGbp:           number;
  hasAnchor:              boolean;
  pricedRowCount:         number;
  unpricedRows:           UnpricedRow[];
  periodStartDate:        string | null;
  lastNote:               string | null;
  lastGapGbp:             number | null;
  lastUnmatchedGbp:       number | null;
  accruedInterestGbp:     number | null;
}

interface ReconciliationResult {
  adjustmentGbp:          number;
  interestGbp:            number;
  transactionsReconciled: number;
  memo:                   string;
  breakdown: {
    gapGbp:             number;
    fxRevalGbp:         number | null;
    rateDriftGbp:       number;
    unmatchedGbp:       number;
  };
}

type Status = 'idle' | 'loading' | 'loaded' | 'running' | 'done' | 'error';

function fmt(n: number, decimals = 2) {
  return n.toLocaleString('en-GB', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function signed(n: number) {
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}£${fmt(Math.abs(n))}`;
}

const S = {
  section: {
    backgroundColor: '#fff',
    borderRadius: '12px',
    padding: '1.5rem',
    boxShadow: '0 1px 3px rgba(0,0,0,0.1)',
    marginBottom: '1.5rem',
  },
  title: { fontSize: '1.25rem', fontWeight: 700 as const, color: '#111827', margin: '0 0 0.25rem' },
  desc:  { fontSize: '0.8125rem', color: '#6b7280', margin: '0 0 1.25rem', lineHeight: 1.5 },
  btnPrimary: {
    padding: '0.5625rem 1.25rem', fontSize: '0.875rem', fontWeight: 700 as const,
    backgroundColor: '#2563eb', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer',
  },
  btnSecondary: {
    padding: '0.5625rem 1.25rem', fontSize: '0.875rem', fontWeight: 700 as const,
    backgroundColor: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db',
    borderRadius: '6px', cursor: 'pointer',
  },
  btnSuccess: {
    padding: '0.5625rem 1.25rem', fontSize: '0.875rem', fontWeight: 700 as const,
    backgroundColor: '#16a34a', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer',
  },
  row:  { display: 'flex' as const, justifyContent: 'space-between', padding: '0.375rem 0', fontSize: '0.875rem', borderBottom: '1px solid #f3f4f6' },
  label: { color: '#6b7280' },
  value: { fontWeight: 600 as const, color: '#111827' },
  errorBox: {
    fontSize: '0.8125rem', color: '#dc2626', backgroundColor: '#fef2f2',
    border: '1px solid #fecaca', borderRadius: '6px', padding: '0.75rem 1rem', marginTop: '1rem',
  },
  warningBox: {
    fontSize: '0.8125rem', color: '#92400e', backgroundColor: '#fffbeb',
    border: '1px solid #fde68a', borderRadius: '6px', padding: '0.75rem 1rem', marginTop: '1rem',
  },
  successBox: {
    backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0',
    borderRadius: '8px', padding: '1rem', color: '#166534', marginTop: '1rem',
  },
  infoBox: {
    fontSize: '0.8125rem', color: '#1e40af', backgroundColor: '#eff6ff',
    border: '1px solid #bfdbfe', borderRadius: '8px', padding: '0.875rem 1rem', marginTop: '1rem',
  },
  inputRow: { display: 'flex' as const, alignItems: 'center', gap: '0.5rem', margin: '1rem 0' },
  input: {
    width: '80px', padding: '0.4rem 0.6rem', fontSize: '0.875rem',
    border: '1px solid #d1d5db', borderRadius: '6px', textAlign: 'right' as const,
  },
  noteInput: {
    width: '100%', padding: '0.5rem 0.6rem', fontSize: '0.875rem',
    border: '1px solid #d1d5db', borderRadius: '6px', textAlign: 'left' as const,
    fontFamily: 'inherit' as const,
  },
  sub: { fontSize: '0.75rem', color: '#6b7280', margin: '0.25rem 0 0', lineHeight: 1.5 },
};

export default function ReconcileEurWiseCard() {
  const [status, setStatus]     = useState<Status>('idle');
  const [data, setData]         = useState<ReconciliationStatus | null>(null);
  const [result, setResult]     = useState<ReconciliationResult | null>(null);
  const [interestRate, setInterestRate] = useState('1.80');
  const [note, setNote]         = useState('');
  const [errorMsg, setError]    = useState('');

  const rate = parseFloat(interestRate) || 0;

  async function handleFetch() {
    setStatus('loading');
    setError('');
    setData(null);
    try {
      const res  = await fetch('/api/tools/reconcile-eur-wise');
      const json = await res.json() as ReconciliationStatus & { error?: string };
      if (!res.ok || json.error) { setError(json.error ?? `HTTP ${res.status}`); setStatus('error'); return; }
      setData(json);
      setStatus('loaded');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error');
      setStatus('error');
    }
  }

  async function handleApply() {
    setStatus('running');
    setError('');
    try {
      const res  = await fetch('/api/tools/reconcile-eur-wise', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interestRate: rate, note: note.trim() || undefined }),
      });
      const json = await res.json() as ReconciliationResult & { error?: string };
      if (!res.ok || json.error) { setError(json.error ?? `HTTP ${res.status}`); setStatus('error'); return; }
      setResult(json);
      setStatus('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error');
      setStatus('error');
    }
  }

  function reset() {
    setStatus('idle'); setData(null); setResult(null); setError('');
  }

  const unmatchedIsMaterial = data !== null && Math.abs(data.unmatchedGbp) >= 1;

  return (
    <div style={S.section}>
      <h2 style={S.title}>Reconcile €Wise Euro</h2>
      <p style={S.desc}>
        Compares the live Wise EUR balance (converted to GBP) against the YNAB cleared balance,
        shows what the gap is made of, then applies a reconciliation entry and marks all cleared
        transactions as reconciled.
      </p>

      {/* Action buttons */}
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
        {(status === 'idle' || status === 'error') && (
          <button style={S.btnPrimary} onClick={handleFetch}>Check Balances</button>
        )}
        {(status === 'done' || status === 'loaded') && (
          <button style={S.btnSecondary} onClick={reset}>Reset</button>
        )}
        {status === 'loading' && (
          <button style={{ ...S.btnPrimary, opacity: 0.6, cursor: 'not-allowed' }} disabled>Loading…</button>
        )}
        {status === 'running' && (
          <button style={{ ...S.btnPrimary, opacity: 0.6, cursor: 'not-allowed' }} disabled>Applying…</button>
        )}
      </div>

      {/* Balance summary */}
      {data && status !== 'done' && (
        <div style={{ marginTop: '1.25rem' }}>
          <div style={S.row}><span style={S.label}>Wise EUR balance</span>         <span style={S.value}>€{fmt(data.wiseEurBalance)}</span></div>
          <div style={S.row}><span style={S.label}>EUR→GBP rate (Wise)</span>      <span style={S.value}>{data.eurGbpRate.toFixed(4)}</span></div>
          <div style={S.row}><span style={S.label}>Wise equivalent in GBP</span>   <span style={S.value}>£{fmt(data.wiseGbpEquivalent)}</span></div>
          <div style={S.row}><span style={S.label}>YNAB cleared balance</span>     <span style={S.value}>£{fmt(data.ynabClearedBalance)}</span></div>
          <div style={{ ...S.row, borderBottom: 'none' }}>
            <span style={S.label}>Gap</span>
            <span style={{ ...S.value, color: data.gap < 0 ? '#dc2626' : data.gap > 0 ? '#16a34a' : '#6b7280' }}>
              {data.gap >= 0 ? '+' : '−'}£{fmt(Math.abs(data.gap))}
            </span>
          </div>
          {data.lastReconciliationDate && (
            <p style={{ ...S.desc, marginTop: '0.75rem', marginBottom: 0 }}>
              Last reconciled: <strong>{data.lastReconciliationDate}</strong> ({data.daysSinceLastRecon} days ago)
              · {data.clearedCount} cleared transactions pending
            </p>
          )}
        </div>
      )}

      {/* What the gap is made of */}
      {data && status !== 'done' && (
        <div style={{ ...S.infoBox, marginTop: '1rem' }}>
          <strong>What the gap is made of</strong>
          <div style={{ marginTop: '0.5rem' }}>
            <div style={S.row}>
              <span style={S.label}>
                {data.hasAnchor
                  ? `FX revaluation of the balance since ${data.periodStartDate}`
                  : 'FX revaluation (no prior reconciliation to revalue against)'}
              </span>
              <span style={{ ...S.value, color: (data.fxRevalGbp ?? 0) >= 0 ? '#16a34a' : '#dc2626' }}>
                {data.fxRevalGbp === null ? '—' : signed(data.fxRevalGbp)}
              </span>
            </div>
            <div style={S.row}>
              <span style={S.label}>
                Rate-basis drift on {data.pricedRowCount} transaction{data.pricedRowCount === 1 ? '' : 's'}
                {data.periodStartDate ? ` since ${data.periodStartDate}` : ''}
              </span>
              <span style={{ ...S.value, color: data.rateDriftGbp >= 0 ? '#16a34a' : '#dc2626' }}>
                {signed(data.rateDriftGbp)}
              </span>
            </div>
            <div style={{ ...S.row, borderBottom: 'none' }}>
              <span style={S.label}>Unmatched movement (needs a look)</span>
              <span style={{ ...S.value, color: data.unmatchedGbp < 0 ? '#dc2626' : '#b45309' }}>
                {signed(data.unmatchedGbp)}
              </span>
            </div>
            <div style={{ ...S.row, borderTop: '1px solid #bfdbfe', borderBottom: 'none', paddingTop: '0.5rem' }}>
              <span style={{ ...S.label, fontWeight: 700, color: '#111827' }}>= Gap</span>
              <span style={{ ...S.value, color: data.gap < 0 ? '#dc2626' : '#16a34a' }}>
                {data.gap >= 0 ? '+' : '−'}£{fmt(Math.abs(data.gap))}
              </span>
            </div>
          </div>
          <p style={S.sub}>
            Revaluation is what the opening EUR balance is worth at today&apos;s rate instead of the
            rate the last reconciliation used. Rate-basis drift is the sum of every transaction
            booked in YNAB at its own day&apos;s rate while the Wise side is valued at today&apos;s
            rate. What is left is money that moved on one side and never reached the other.
          </p>
        </div>
      )}

      {/* Rows with no EUR amount */}
      {data && data.unpricedRows.length > 0 && (
        <div style={S.warningBox}>
          <strong>⚠ {data.unpricedRows.length} transaction{data.unpricedRows.length === 1 ? '' : 's'} with no EUR amount in the memo</strong>
          <ul style={{ margin: '0.5rem 0 0', paddingLeft: '1.25rem' }}>
            {data.unpricedRows.map((row, i) => (
              <li key={i}>
                {row.date} · {row.payee ?? 'unknown payee'} · £{fmt(Math.abs(row.gbp))}
              </li>
            ))}
          </ul>
          <p style={S.sub}>
            These were booked in YNAB without the EUR amount, so they cannot be re-valued against
            today&apos;s rate and are carried at face value. A EUR charge booked as GBP loses its
            EUR side entirely.
          </p>
        </div>
      )}

      {/* Last reconciliation, read back from the memo */}
      {data && data.lastReconciliationDate && (
        <div style={S.infoBox}>
          <strong>Last reconciliation (read from its memo)</strong>
          <div style={{ marginTop: '0.5rem' }}>
            <div style={S.row}>
              <span style={S.label}>Gap then</span>
              <span style={S.value}>{data.lastGapGbp === null ? '—' : signed(data.lastGapGbp)}</span>
            </div>
            <div style={S.row}>
              <span style={S.label}>Unmatched then</span>
              <span style={S.value}>{data.lastUnmatchedGbp === null ? '—' : signed(data.lastUnmatchedGbp)}</span>
            </div>
            <div style={{ ...S.row, borderBottom: 'none' }}>
              <span style={S.label}>Note</span>
              <span style={{ ...S.value, fontWeight: 400 }}>{data.lastNote ?? '—'}</span>
            </div>
          </div>
          <p style={S.sub}>
            The note is written into the reconciliation memo, so it comes back on the next run.
          </p>
        </div>
      )}

      {/* Inputs */}
      {data && status !== 'done' && (
        <>
          <div style={S.inputRow}>
            <label style={{ fontSize: '0.875rem', color: '#374151' }}>
              Current Wise EUR interest rate:
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="100"
              value={interestRate}
              onChange={e => setInterestRate(e.target.value)}
              style={S.input}
            />
            <span style={{ fontSize: '0.875rem', color: '#374151' }}>% per year</span>
          </div>

          {data.accruedInterestGbp !== null && (
            <p style={{ ...S.desc, marginTop: '-0.5rem', marginBottom: '0.75rem' }}>
              Accrued interest over {data.daysSinceLastRecon} days ≈{' '}
              <strong>£{fmt(data.accruedInterestGbp)}</strong> — informational only. Wise now pays
              interest as a visible transaction, so it is already in both balances and explains
              nothing about the gap.
            </p>
          )}

          <div style={{ marginBottom: '1rem' }}>
            <label style={{ fontSize: '0.875rem', color: '#374151', display: 'block', marginBottom: '0.35rem' }}>
              Note for next time (written into the reconciliation memo):
            </label>
            <input
              type="text"
              maxLength={120}
              placeholder="e.g. 14 Dec eBay EUR 106.51 still pending, not imported yet"
              value={note}
              onChange={e => setNote(e.target.value)}
              style={S.noteInput}
            />
          </div>

          {unmatchedIsMaterial && (
            <div style={S.warningBox}>
              <strong>⚠ {signed(data.unmatchedGbp)} of the movement is unmatched</strong>
              <div style={{ marginTop: '0.25rem' }}>
                Money moved on one side and never reached the other — a transaction that has not
                been imported yet, a fee booked on one side only, or a charge booked in the wrong
                currency. Worth a look, but it does not stop you reconciling: the adjustment and
                the memo record the gap and this breakdown.
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: '0.75rem', marginTop: '1rem' }}>
            <button style={S.btnSuccess} onClick={handleApply}>
              Accept &amp; Reconcile ({data.gap >= 0 ? '+' : '−'}£{fmt(Math.abs(data.gap))})
            </button>
            <button style={S.btnSecondary} onClick={reset}>Cancel</button>
          </div>
        </>
      )}

      {/* Success */}
      {status === 'done' && result && (
        <div style={S.successBox}>
          <p style={{ margin: '0 0 0.5rem', fontWeight: 700 }}>Reconciliation complete</p>
          <p style={{ margin: '0 0 0.25rem', fontSize: '0.8125rem' }}>
            Adjustment: <strong>{result.adjustmentGbp >= 0 ? '+' : '−'}£{fmt(Math.abs(result.adjustmentGbp))}</strong>
          </p>
          <p style={{ margin: '0 0 0.25rem', fontSize: '0.8125rem' }}>
            Unmatched movement carried into the memo: <strong>{signed(result.breakdown.unmatchedGbp)}</strong>
          </p>
          <p style={{ margin: '0 0 0.25rem', fontSize: '0.8125rem' }}>
            Transactions reconciled: <strong>{result.transactionsReconciled}</strong>
          </p>
          <p style={{ margin: 0, fontSize: '0.75rem', color: '#4b7c59', fontFamily: 'monospace' }}>
            {result.memo}
          </p>
        </div>
      )}

      {/* Error */}
      {status === 'error' && errorMsg && (
        <div style={S.errorBox}>
          {errorMsg}
        </div>
      )}
    </div>
  );
}
