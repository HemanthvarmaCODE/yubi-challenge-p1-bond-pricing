import React, { useState, useEffect, useMemo } from 'react';
import { createRoot } from 'react-dom/client';

function IconChart() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 3v18h18" />
      <path d="m7 15 4-4 4 3 5-7" />
    </svg>
  );
}

function IconActivity() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
    </svg>
  );
}

function IconLayers() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 17 12 22 22 17" />
      <polyline points="2 12 12 17 22 12" />
    </svg>
  );
}

function IconShield() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function ElasticityChart({ curve }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  if (!curve || curve.length === 0) return null;

  const w = 620;
  const h = 215;
  const padL = 48;
  const padR = 26;
  const padT = 24;
  const padB = 38;

  const minQ = Math.min(...curve.map((d) => d.projectedQuantity)) * 0.94;
  const maxQ = Math.max(...curve.map((d) => d.projectedQuantity)) * 1.06;
  const minP = Math.min(...curve.map((d) => d.shockedDirtyPrice));
  const maxP = Math.max(...curve.map((d) => d.shockedDirtyPrice));

  const xScale = (p) => (maxP === minP ? w / 2 : padL + ((p - minP) / (maxP - minP)) * (w - padL - padR));
  const yScale = (q) => (maxQ === minQ ? h / 2 : h - padB - ((q - minQ) / (maxQ - minQ)) * (h - padT - padB));

  const pathD = curve
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${xScale(pt.shockedDirtyPrice).toFixed(1)} ${yScale(pt.projectedQuantity).toFixed(1)}`)
    .join(' ');

  const hovered = hoverIdx !== null ? curve[hoverIdx] : null;

  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        {[0.25, 0.5, 0.75].map((f) => {
          const y = padT + f * (h - padT - padB);
          const qVal = maxQ - f * (maxQ - minQ);
          return (
            <g key={f}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#1c2942" strokeDasharray="3 3" />
              <text x={padL - 6} y={y + 3} fill="#6e84a8" fontSize="9.5" textAnchor="end">
                {qVal.toFixed(0)}
              </text>
            </g>
          );
        })}

        <line x1={padL} y1={h - padB} x2={w - padR} y2={h - padB} stroke="#334566" />
        <line x1={padL} y1={padT} x2={padL} y2={h - padB} stroke="#334566" />
        <path d={pathD} fill="none" stroke="#10b981" strokeWidth="2.5" />

        {curve.map((pt, i) => {
          const cx = xScale(pt.shockedDirtyPrice);
          const cy = yScale(pt.projectedQuantity);
          const isZero = pt.yieldShockBps === 0;
          const isHovered = hoverIdx === i;
          return (
            <g
              key={i}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
            >
              {isHovered && (
                <line x1={cx} y1={padT} x2={cx} y2={h - padB} stroke="rgba(99,102,241,0.45)" strokeDasharray="2 2" />
              )}
              <circle
                cx={cx}
                cy={cy}
                r={isHovered ? 6.5 : isZero ? 5 : 3.8}
                fill={isZero ? '#f59e0b' : '#6366f1'}
                stroke="#0b111e"
                strokeWidth="1.5"
              />
              <text x={cx} y={cy - 10} fill="#9fb2cf" fontSize="9.5" textAnchor="middle">
                {pt.yieldShockBps >= 0 ? `+${pt.yieldShockBps}` : pt.yieldShockBps}bp
              </text>
            </g>
          );
        })}

        <text x={(padL + w - padR) / 2} y={h - 9} fill="#8fa3c2" fontSize="10.5" textAnchor="middle">
          Dirty Price P across Yield Shocks (-50bp to +50bp)
        </text>
        <text x={14} y={h / 2} fill="#8fa3c2" fontSize="10.5" textAnchor="middle" transform={`rotate(-90 14 ${h / 2})`}>
          Demand Q(P)
        </text>
      </svg>

      {hovered && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            padding: '7px 12px',
            borderTop: '1px solid #1e2b45',
            fontSize: '0.76rem',
            color: '#cbd5e1'
          }}
        >
          <span>Shock: <strong>{hovered.yieldShockBps >= 0 ? `+${hovered.yieldShockBps}` : hovered.yieldShockBps} bps</strong></span>
          <span>Shocked YTM: <strong>{(hovered.shockedYield * 100).toFixed(3)}%</strong></span>
          <span>Dirty Price: <strong>{hovered.shockedDirtyPrice.toFixed(4)}</strong></span>
          <span>Demand Q(P): <strong>{hovered.projectedQuantity.toFixed(2)}</strong></span>
          <span>Point Elasticity: <strong>{hovered.pointPriceElasticity.toFixed(3)}</strong></span>
        </div>
      )}
    </div>
  );
}

function YieldCurveChart({ curves }) {
  if (!curves || Object.keys(curves).length === 0) return null;
  const entries = Object.entries(curves);
  const allPts = entries.flatMap(([, pts]) => pts);
  const maxT = Math.max(...allPts.map((p) => p.tenorYears));
  const minR = Math.min(...allPts.map((p) => p.zeroRate)) - 0.002;
  const maxR = Math.max(...allPts.map((p) => p.zeroRate)) + 0.002;

  const w = 640;
  const h = 185;
  const padL = 48;
  const padR = 20;
  const padT = 18;
  const padB = 30;
  const colors = ['#6366f1', '#10b981', '#f59e0b', '#06b6d4'];

  const xScale = (t) => padL + (t / maxT) * (w - padL - padR);
  const yScale = (r) => h - padB - ((r - minR) / Math.max(1e-6, maxR - minR)) * (h - padT - padB);

  return (
    <div className="chart-wrap" style={{ marginBottom: 16 }}>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        <line x1={padL} y1={h - padB} x2={w - padR} y2={h - padB} stroke="#334566" />
        <line x1={padL} y1={padT} x2={padL} y2={h - padB} stroke="#334566" />
        {[0, 0.5, 1].map((f) => {
          const y = padT + f * (h - padT - padB);
          const r = maxR - f * (maxR - minR);
          return (
            <g key={f}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#1c2942" strokeDasharray="3 3" />
              <text x={padL - 6} y={y + 3} fill="#6e84a8" fontSize="9.5" textAnchor="end">
                {(r * 100).toFixed(2)}%
              </text>
            </g>
          );
        })}
        {entries.map(([curveId, pts], idx) => {
          const d = pts
            .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xScale(p.tenorYears).toFixed(1)} ${yScale(p.zeroRate).toFixed(1)}`)
            .join(' ');
          return (
            <g key={curveId}>
              <path d={d} fill="none" stroke={colors[idx % colors.length]} strokeWidth="2.2" />
              {pts.map((p, j) => (
                <circle key={j} cx={xScale(p.tenorYears)} cy={yScale(p.zeroRate)} r="2.8" fill={colors[idx % colors.length]} />
              ))}
            </g>
          );
        })}
        <text x={(padL + w - padR) / 2} y={h - 7} fill="#8fa3c2" fontSize="10" textAnchor="middle">
          Tenor (Years, 0.25Y – {maxT}Y)
        </text>
      </svg>
      <div style={{ display: 'flex', gap: 14, padding: '6px 12px', fontSize: '0.75rem', flexWrap: 'wrap' }}>
        {entries.map(([curveId], idx) => (
          <span key={curveId} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#cbd5e1' }}>
            <span style={{ width: 10, height: 3, background: colors[idx % colors.length], display: 'inline-block' }} />
            {curveId}
          </span>
        ))}
      </div>
    </div>
  );
}

function App() {
  const [tab, setTab] = useState('workbench');
  const [health, setHealth] = useState(null);
  const [instruments, setInstruments] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [form, setForm] = useState({
    valuationDate: '2026-06-01',
    settlementDate: '2026-06-02',
    mode: 'fast',
    dayCount: 'ACT/ACT_ICMA',
    useYieldOverride: false,
    yieldOverride: 0.05,
    quantity: 100,
    elasticityModel: 'isoelastic',
    priceElasticity: -1.6
  });
  const [priced, setPriced] = useState(null);
  const [parityCheck, setParityCheck] = useState(null);
  const [telemetry, setTelemetry] = useState(null);
  const [snapshots, setSnapshots] = useState([]);
  const [selectedSnapIdx, setSelectedSnapIdx] = useState(0);
  const [burstCount, setBurstCount] = useState(10000);
  const [burstResult, setBurstResult] = useState(null);
  const [loadingAction, setLoadingAction] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const loading = loadingAction !== '';

  function showToast(msg) {
    setToast(msg);
  }

  async function refreshAll() {
    const [healthRes, instRes, snapRes, metRes] = await Promise.all([
      fetch('/api/v1/health').then((r) => r.json()),
      fetch('/api/v1/instruments').then((r) => r.json()),
      fetch('/api/v1/snapshots').then((r) => r.json()),
      fetch('/api/v1/metrics').then((r) => r.json())
    ]);
    setHealth(healthRes);
    setInstruments(instRes.instruments || []);
    setSnapshots(snapRes.snapshots || []);
    if (snapRes.snapshots?.length > 0) {
      setSelectedSnapIdx(snapRes.snapshots.length - 1);
    }
    setTelemetry(metRes);
    return instRes.instruments || [];
  }

  useEffect(() => {
    (async () => {
      try {
        const list = await refreshAll();
        if (list.length > 0) {
          setSelectedId(list[0].instrumentId);
          setForm((f) => ({ ...f, dayCount: list[0].dayCount }));
        }
      } catch (e) {
        setError(e.message || 'Failed to connect to pricing engine');
      }
    })();
  }, []);

  const activeInstrument = useMemo(
    () => instruments.find((i) => i.instrumentId === selectedId) || null,
    [instruments, selectedId]
  );

  const validationErrors = useMemo(() => {
    const errs = {};
    const qty = Number(form.quantity);
    if (!Number.isFinite(qty) || qty <= 0) errs.quantity = 'Quantity must be > 0';
    if (form.useYieldOverride) {
      const y = Number(form.yieldOverride);
      if (!Number.isFinite(y) || y <= -0.95 || y > 10) errs.yieldOverride = 'Yield must be between -0.95 and 10.0';
    }
    if (!form.valuationDate) errs.valuationDate = 'Required';
    if (!form.settlementDate) errs.settlementDate = 'Required';
    return errs;
  }, [form]);

  const settlementWarning =
    form.settlementDate && form.valuationDate && form.settlementDate < form.valuationDate
      ? 'Settlement date is earlier than valuation date (negative carry).'
      : '';

  function onSelectInstrument(id) {
    setSelectedId(id);
    const found = instruments.find((i) => i.instrumentId === id);
    if (found) {
      setForm((f) => ({ ...f, dayCount: found.dayCount }));
    }
  }

  function buildPricePayload(modeOverride) {
    const termSheet = { ...activeInstrument, dayCount: form.dayCount };
    return {
      customerId: 'UI-DESK-001',
      lane: 'interactive',
      termSheet,
      valuationDate: form.valuationDate,
      settlementDate: form.settlementDate,
      quantity: Number(form.quantity),
      includeSchedule: true,
      demandParams: {
        model: form.elasticityModel,
        baseQuantity: Number(form.quantity),
        referencePrice: 100,
        priceElasticity: Number(form.priceElasticity),
        maxQuantity: Number(form.quantity) * 2.2,
        steepness: 12,
        includeCurve: true
      },
      config: {
        mode: modeOverride || form.mode,
        yieldOverride: form.useYieldOverride ? Number(form.yieldOverride) : null,
        spreadBps: activeInstrument.spreadBps
      }
    };
  }

  async function runPrice(e) {
    if (e) e.preventDefault();
    if (!activeInstrument || Object.keys(validationErrors).length > 0) return;
    setLoadingAction('price');
    setError('');
    setParityCheck(null);
    try {
      const res = await fetch('/api/v1/price', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPricePayload())
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Pricing failed');
      setPriced(data);
      const met = await fetch('/api/v1/metrics').then((r) => r.json());
      setTelemetry(met);
      showToast(`Priced ${data.instrumentId} in ${data.unitMetrics.mode.toUpperCase()} mode (snapshot ${data.snapshotVersion}).`);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingAction('');
    }
  }

  async function runParityCompare() {
    if (!activeInstrument || Object.keys(validationErrors).length > 0) return;
    setLoadingAction('parity');
    setError('');
    try {
      const [fastRes, exactRes] = await Promise.all([
        fetch('/api/v1/price', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildPricePayload('fast'))
        }).then((r) => r.json()),
        fetch('/api/v1/price', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildPricePayload('exact'))
        }).then((r) => r.json())
      ]);
      if (!fastRes.ok || !exactRes.ok) {
        throw new Error(fastRes.error || exactRes.error || 'Parity comparison failed');
      }
      setPriced(form.mode === 'exact' ? exactRes : fastRes);
      const dirtyDiff = Math.abs(fastRes.unitMetrics.dirtyPrice - exactRes.unitMetrics.dirtyPrice);
      const cleanDiff = Math.abs(fastRes.unitMetrics.cleanPrice - exactRes.unitMetrics.cleanPrice);
      const ytmDiff = Math.abs(fastRes.unitMetrics.ytm - exactRes.unitMetrics.ytm);
      setParityCheck({
        fastDirty: fastRes.unitMetrics.dirtyPrice,
        exactDirty: exactRes.unitMetrics.dirtyPrice,
        dirtyDiff,
        cleanDiff,
        ytmDiff,
        passed: dirtyDiff < 1e-8 && ytmDiff < 1e-8
      });
      const met = await fetch('/api/v1/metrics').then((r) => r.json());
      setTelemetry(met);
      showToast(`Fast vs Exact parity verified: ΔDirty = ${dirtyDiff.toExponential(2)}.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingAction('');
    }
  }

  async function runBurst() {
    setLoadingAction('burst');
    setError('');
    try {
      const res = await fetch('/api/v1/benchmark/10k', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: burstCount })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Benchmark failed');
      setBurstResult(data);
      setTelemetry(data.telemetry);
      showToast(`Completed ${data.summary.total.toLocaleString()} requests in ${data.summary.wallTimeMs.toFixed(1)} ms (${data.summary.throughputReqPerSec.toLocaleString()} req/s).`);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingAction('');
    }
  }

  async function updateSamplingRate(rate) {
    setError('');
    try {
      const res = await fetch('/api/v1/verification/sampling', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ samplingRate: Number(rate) })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update sampling rate');
      const met = await fetch('/api/v1/metrics').then((r) => r.json());
      setTelemetry(met);
      showToast(`C9 Exact-Mode verification sampling rate set to ${(data.samplingRate * 100).toFixed(0)}%.`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function shockSnapshot(bps) {
    setLoadingAction('snapshot');
    setError('');
    try {
      const latest = snapshots[snapshots.length - 1];
      if (!latest) return;
      const dy = bps / 10000;
      const shockedCurves = {};
      for (const [k, pts] of Object.entries(latest.curves)) {
        shockedCurves[k] = pts.map((p) => ({
          tenorYears: p.tenorYears,
          zeroRate: Number((p.zeroRate + dy).toFixed(6))
        }));
      }
      const res = await fetch('/api/v1/snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asOfDate: latest.asOfDate,
          label: `shocked_${bps >= 0 ? '+' : ''}${bps}bps`,
          curves: shockedCurves,
          indexRates: latest.indexRates,
          benchmarkQuotes: latest.benchmarkQuotes
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to publish snapshot');
      await refreshAll();
      showToast(`Published immutable snapshot ${data.snapshot.snapshotVersion} (${bps >= 0 ? '+' : ''}${bps} bps).`);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingAction('');
    }
  }

  const displayedSnap = snapshots[selectedSnapIdx] || snapshots[snapshots.length - 1] || null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-wrap">
          <div className="brand-mark">
            <IconChart />
          </div>
          <div className="brand">
            <h1>
              Yubi Bond Pricing Engine
              <span className="badge teal">Problem 1 · C1–C9</span>
            </h1>
            <p>Deterministic Fixed-Income Analytics · Dual Float64 / BigInt18 Core · Shared-Nothing Shards</p>
          </div>
        </div>

        <div className="topbar-right">
          {health && (
            <div className="health-pill" title="Live Engine Status">
              <span className={`health-dot ${health.status === 'ok' ? '' : 'offline'}`} />
              <span>{health.shards} shards</span>
              <span>·</span>
              <span className="mono">{health.snapshotVersion}</span>
              <span>·</span>
              <span>{health.persistence?.mode || 'in-memory'}</span>
            </div>
          )}

          <nav className="tabs" aria-label="Primary sections">
            <button className={`tab-btn ${tab === 'workbench' ? 'active' : ''}`} onClick={() => setTab('workbench')}>
              <IconChart />
              Workbench
            </button>
            <button className={`tab-btn ${tab === 'pipeline' ? 'active' : ''}`} onClick={() => setTab('pipeline')}>
              <IconActivity />
              C1–C9 & Burst
            </button>
            <button className={`tab-btn ${tab === 'snapshots' ? 'active' : ''}`} onClick={() => setTab('snapshots')}>
              <IconLayers />
              Snapshots ({snapshots.length})
            </button>
          </nav>
        </div>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button className="dismiss-btn" onClick={() => setError('')} aria-label="Dismiss error">✕</button>
        </div>
      )}

      {toast && (
        <div className="toast-banner" role="status">
          <span>{toast}</span>
          <button className="dismiss-btn" onClick={() => setToast('')} aria-label="Dismiss notification">✕</button>
        </div>
      )}

      {tab === 'workbench' && (
        <div className="grid-2">
          <form className="card" onSubmit={runPrice}>
            <div className="card-header">
              <h2>Order Ticket & Term Sheet</h2>
              <span className="badge">C1 → C8</span>
            </div>

            <div className="field">
              <label htmlFor="instrument-select">Instrument Template</label>
              <select id="instrument-select" value={selectedId} onChange={(e) => onSelectInstrument(e.target.value)}>
                {instruments.map((inst) => (
                  <option key={inst.instrumentId} value={inst.instrumentId}>
                    {inst.instrumentId} ({inst.bondType} · {inst.currency})
                  </option>
                ))}
              </select>
            </div>

            {activeInstrument && (
              <div className="inst-summary">
                <div className="inst-summary-row">
                  <span>Type: <strong>{activeInstrument.bondType}</strong></span>
                  <span>Freq: <strong>{activeInstrument.frequency}x/yr</strong></span>
                  <span>Curve: <strong>{activeInstrument.curveId}</strong></span>
                </div>
                <div className="inst-summary-row">
                  <span>Issue: <strong>{activeInstrument.issueDate}</strong></span>
                  <span>Maturity: <strong>{activeInstrument.maturityDate}</strong></span>
                </div>
                <div className="inst-summary-row">
                  <span>Coupon: <strong>{(activeInstrument.couponRate * 100).toFixed(3)}%</strong></span>
                  <span>Spread: <strong>{activeInstrument.spreadBps} bps</strong></span>
                  <span>Cal: <strong>{activeInstrument.calendar}</strong></span>
                </div>
              </div>
            )}

            <div className="section-label">Conventions & Pricing Engine</div>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="daycount-select">Day-Count Rule</label>
                <select id="daycount-select" value={form.dayCount} onChange={(e) => setForm({ ...form, dayCount: e.target.value })}>
                  <option value="ACT/ACT_ICMA">ACT/ACT_ICMA</option>
                  <option value="ACT/ACT_ISDA">ACT/ACT_ISDA</option>
                  <option value="ACT/360">ACT/360</option>
                  <option value="ACT/365F">ACT/365F</option>
                  <option value="30/360_US">30/360_US</option>
                  <option value="30E/360">30E/360</option>
                  <option value="30E/360_ISDA">30E/360_ISDA</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="mode-select">C6 Pricing Mode</label>
                <select id="mode-select" value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
                  <option value="fast">Fast (Float64)</option>
                  <option value="exact">Exact (BigInt 10^18)</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="val-date">Valuation Date</label>
                <input
                  id="val-date"
                  type="date"
                  className={validationErrors.valuationDate ? 'invalid' : ''}
                  value={form.valuationDate}
                  onChange={(e) => setForm({ ...form, valuationDate: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="settle-date">Settlement Date (C8)</label>
                <input
                  id="settle-date"
                  type="date"
                  className={validationErrors.settlementDate ? 'invalid' : ''}
                  value={form.settlementDate}
                  onChange={(e) => setForm({ ...form, settlementDate: e.target.value })}
                />
              </div>
            </div>
            {settlementWarning && <div className="field-warn" style={{ marginBottom: 8 }}>{settlementWarning}</div>}

            <div className="section-label">Customer Order & Demand Elasticity</div>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="qty-input">Quantity (Face Units)</label>
                <input
                  id="qty-input"
                  type="number"
                  min="1"
                  step="1"
                  className={validationErrors.quantity ? 'invalid' : ''}
                  value={form.quantity}
                  onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                />
                {validationErrors.quantity && <span className="field-hint">{validationErrors.quantity}</span>}
              </div>
              <div className="field">
                <label htmlFor="elast-model">Elasticity Model</label>
                <select id="elast-model" value={form.elasticityModel} onChange={(e) => setForm({ ...form, elasticityModel: e.target.value })}>
                  <option value="isoelastic">Isoelastic</option>
                  <option value="linear">Linear</option>
                  <option value="logistic">Logistic Bookbuild</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="eps-input">Price Elasticity (ε_P)</label>
                <input id="eps-input" type="number" step="0.1" value={form.priceElasticity} onChange={(e) => setForm({ ...form, priceElasticity: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="yield-src">Yield Source</label>
                <select id="yield-src" value={form.useYieldOverride ? 'override' : 'curve'} onChange={(e) => setForm({ ...form, useYieldOverride: e.target.value === 'override' })}>
                  <option value="curve">C5 Zero Curve + Spread</option>
                  <option value="override">Quoted Yield Override</option>
                </select>
              </div>
            </div>

            {form.useYieldOverride && (
              <div className="field">
                <label htmlFor="yield-override">Quoted Yield (decimal, e.g. 0.0525)</label>
                <input
                  id="yield-override"
                  type="number"
                  step="0.0005"
                  className={validationErrors.yieldOverride ? 'invalid' : ''}
                  value={form.yieldOverride}
                  onChange={(e) => setForm({ ...form, yieldOverride: e.target.value })}
                />
                {validationErrors.yieldOverride && <span className="field-hint">{validationErrors.yieldOverride}</span>}
              </div>
            )}

            <div className="btn-row">
              <button className="btn-primary" type="submit" disabled={loading || Object.keys(validationErrors).length > 0}>
                {loadingAction === 'price' && <span className="spinner" />}
                {loadingAction === 'price' ? 'Pricing via C1–C8...' : 'Execute Deterministic Price & Elasticity'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={runParityCompare}
                disabled={loading || Object.keys(validationErrors).length > 0}
              >
                {loadingAction === 'parity' && <span className="spinner" />}
                <IconShield />
                {loadingAction === 'parity' ? 'Verifying Fast vs Exact...' : 'Compare Fast (Float64) vs Exact (BigInt18)'}
              </button>
            </div>
          </form>

          <div>
            {!priced ? (
              <div className="card empty-state">
                <h2>Ready for Deterministic Valuation</h2>
                <p>
                  Configure an instrument term sheet on the left to compute Clean/Dirty Price, Accrued Interest, YTM/YTW, Duration, Convexity, DV01, C4 Cash-Flow Schedule, and C8 Demand Elasticity across ±50 bps shocks.
                </p>
                <button className="btn-secondary" type="button" onClick={runPrice} disabled={loading || !activeInstrument}>
                  Price Selected Instrument Now
                </button>
              </div>
            ) : (
              <>
                {parityCheck && (
                  <div className="parity-strip">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <IconShield />
                      <strong>Fast vs Exact Parity {parityCheck.passed ? 'PASSED' : 'BREACH'}</strong>
                    </div>
                    <span className="mono">Fast: {parityCheck.fastDirty.toFixed(8)}</span>
                    <span className="mono">Exact: {parityCheck.exactDirty.toFixed(8)}</span>
                    <span className="mono">ΔDirty: {parityCheck.dirtyDiff.toExponential(2)}</span>
                    <span className="mono">ΔYTM: {parityCheck.ytmDiff.toExponential(2)}</span>
                  </div>
                )}

                <div className="kpi-grid">
                  <div className="kpi">
                    <div className="label">Dirty Price</div>
                    <div className="val">{priced.unitMetrics.dirtyPrice.toFixed(6)}</div>
                    <div className="sub">Mode: {priced.unitMetrics.mode.toUpperCase()}</div>
                  </div>
                  <div className="kpi">
                    <div className="label">Clean Price</div>
                    <div className="val">{priced.unitMetrics.cleanPrice.toFixed(6)}</div>
                    <div className="sub">Accrued: {priced.unitMetrics.accruedInterest.toFixed(6)}</div>
                  </div>
                  <div className="kpi">
                    <div className="label">YTM / YTW</div>
                    <div className="val">{(priced.unitMetrics.ytm * 100).toFixed(4)}%</div>
                    <div className="sub">YTW: {(priced.unitMetrics.yieldToWorst * 100).toFixed(4)}%</div>
                  </div>
                  <div className="kpi">
                    <div className="label">Mod Duration / DV01</div>
                    <div className="val">{priced.unitMetrics.modifiedDuration.toFixed(4)}</div>
                    <div className="sub">DV01: {priced.unitMetrics.dv01.toFixed(5)} · Conv: {priced.unitMetrics.convexity.toFixed(2)}</div>
                  </div>
                </div>

                {priced.elasticity && (
                  <div className="card">
                    <div className="card-header">
                      <h2>C8 Customer Position & Price Elasticity of Demand</h2>
                      <span className="badge teal">{priced.elasticity.model}</span>
                    </div>
                    <div className="kpi-grid" style={{ marginBottom: 14 }}>
                      <div className="kpi">
                        <div className="label">Position Dirty Value</div>
                        <div className="val">{priced.position.marketValueDirty.toFixed(2)}</div>
                        <div className="sub">Face: {priced.position.notionalFace.toLocaleString()}</div>
                      </div>
                      <div className="kpi">
                        <div className="label">Projected Demand Q(P)</div>
                        <div className="val">{priced.elasticity.projectedDemandQuantity.toFixed(2)}</div>
                        <div className="sub">Δ vs Base: {priced.elasticity.demandDeltaPct.toFixed(2)}%</div>
                      </div>
                      <div className="kpi">
                        <div className="label">Point Price Elasticity</div>
                        <div className="val">{priced.elasticity.pointPriceElasticity.toFixed(3)}</div>
                        <div className="sub">Yield Elast: {priced.elasticity.yieldElasticity.toFixed(3)}</div>
                      </div>
                      <div className="kpi">
                        <div className="label">Position DV01</div>
                        <div className="val">{priced.position.positionDV01.toFixed(4)}</div>
                        <div className="sub">Settle Δ: {priced.settlementDeltaDays}d</div>
                      </div>
                    </div>
                    <ElasticityChart curve={priced.elasticity.demandCurve} />
                  </div>
                )}

                {priced.schedule && (
                  <div className="card">
                    <div className="card-header">
                      <h2>C4 Static Cash-Flow Schedule ({priced.schedule.length} periods)</h2>
                      <span className="badge teal">Shard-Cached · Key {priced.pricingKey?.slice(0, 10)}…</span>
                    </div>
                    <div className="table-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>Accrual Start</th>
                            <th>Accrual End</th>
                            <th>Payment Date</th>
                            <th>DCF</th>
                            <th>Notional</th>
                            <th>Coupon</th>
                            <th>Principal</th>
                          </tr>
                        </thead>
                        <tbody>
                          {priced.schedule.map((p) => (
                            <tr key={p.index}>
                              <td>{p.index + 1}</td>
                              <td className="mono">{p.accrualStart}</td>
                              <td className="mono">{p.accrualEnd}</td>
                              <td className="mono">{p.paymentDate}</td>
                              <td className="mono">{p.dcfValue.toFixed(6)}</td>
                              <td className="mono">{p.notional.toFixed(2)}</td>
                              <td className="mono">{(p.fixedCouponRate * 100).toFixed(3)}%</td>
                              <td className="mono">{p.principalPayment.toFixed(2)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {tab === 'pipeline' && telemetry && (
        <div>
          <div className="card">
            <div className="card-header" style={{ marginBottom: 0 }}>
              <div>
                <h2>Burst Stress Benchmark (C1 → C9)</h2>
                <p className="card-subtitle">
                  Dispatches mixed interactive/bulk requests across {telemetry.c3Router.shardCount} shared-nothing worker threads with Zipf skew & C9 Exact-Mode verification.
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <select
                  aria-label="Burst request count"
                  value={burstCount}
                  onChange={(e) => setBurstCount(Number(e.target.value))}
                  style={{ background: '#151f33', color: '#eef3fb', border: '1px solid #23314c', padding: '8px 10px', borderRadius: 8, fontSize: '0.82rem' }}
                >
                  <option value={2500}>2,500 Requests</option>
                  <option value={10000}>10,000 Requests</option>
                  <option value={25000}>25,000 Requests</option>
                </select>
                <button className="btn-primary" style={{ width: 'auto' }} onClick={runBurst} disabled={loading}>
                  {loadingAction === 'burst' && <span className="spinner" />}
                  {loadingAction === 'burst' ? 'Running Burst...' : `Run ${burstCount.toLocaleString()}-Request Burst`}
                </button>
              </div>
            </div>
          </div>

          {burstResult && (
            <div className="kpi-grid">
              <div className="kpi">
                <div className="label">Burst Wall Time</div>
                <div className="val">{burstResult.summary.wallTimeMs.toFixed(1)} ms</div>
                <div className="sub">Throughput: {burstResult.summary.throughputReqPerSec.toLocaleString()} req/s</div>
              </div>
              <div className="kpi">
                <div className="label">C2 Dedup Collapse</div>
                <div className="val">{burstResult.summary.dedupedRequests.toLocaleString()} / {burstResult.summary.total.toLocaleString()}</div>
                <div className="sub">Unique Shard Jobs: {burstResult.summary.uniqueJobsComputed}</div>
              </div>
              <div className="kpi">
                <div className="label">Latency p50 / p95 / p99</div>
                <div className="val">{telemetry.latencyMs.p50.toFixed(3)} ms</div>
                <div className="sub">p95: {telemetry.latencyMs.p95.toFixed(3)} · p99: {telemetry.latencyMs.p99.toFixed(3)}</div>
              </div>
              <div className="kpi">
                <div className="label">C9 Exact Parity</div>
                <div className="val">{telemetry.c9Verification.passedCount} / {telemetry.c9Verification.sampledCount}</div>
                <div className="sub">Max Δ: {telemetry.c9Verification.maxDirtyParityError.toExponential(2)}</div>
              </div>
            </div>
          )}

          <div className="pipeline-row">
            <div className="stage-box">
              <div className="stage-title">C1 Admission <span className="badge">16:1</span></div>
              <div className="stage-metric"><span>Interactive</span><strong>{telemetry.c1Admission.acceptedInteractive.toLocaleString()}</strong></div>
              <div className="stage-metric"><span>Bulk</span><strong>{telemetry.c1Admission.acceptedBulk.toLocaleString()}</strong></div>
              <div className="stage-metric"><span>Backpressure 429</span><strong>{telemetry.c1Admission.rejectedBackpressure}</strong></div>
            </div>
            <div className="stage-box compute">
              <div className="stage-title">C2 Dedup <span className="badge">SHA-256</span></div>
              <div className="stage-metric"><span>Total In</span><strong>{telemetry.c2Dedup.totalRequests.toLocaleString()}</strong></div>
              <div className="stage-metric"><span>Unique Jobs</span><strong>{telemetry.c2Dedup.uniqueJobsCreated.toLocaleString()}</strong></div>
              <div className="stage-metric"><span>Collapse Ratio</span><strong>{(telemetry.c2Dedup.dedupCollapseRatio * 100).toFixed(1)}%</strong></div>
            </div>
            <div className="stage-box compute">
              <div className="stage-title">C3 Router <span className="badge">Ring</span></div>
              <div className="stage-metric"><span>Shards</span><strong>{telemetry.c3Router.shardCount}</strong></div>
              <div className="stage-metric"><span>Hot Instruments</span><strong>{telemetry.c3Router.hotInstrumentsDetected}</strong></div>
              <div className="stage-metric"><span>Hot Replicated</span><strong>{telemetry.c3Router.hotRoutedJobs}</strong></div>
            </div>
            <div className="stage-box storage">
              <div className="stage-title">C7 LFU Store <span className="badge teal">O(1)</span></div>
              <div className="stage-metric"><span>Entries</span><strong>{telemetry.c7ResultStore.totalEntries}</strong></div>
              <div className="stage-metric"><span>Hits / Misses</span><strong>{telemetry.c7ResultStore.hits} / {telemetry.c7ResultStore.misses}</strong></div>
              <div className="stage-metric"><span>Hit Rate</span><strong>{(telemetry.c7ResultStore.hitRate * 100).toFixed(1)}%</strong></div>
            </div>
            <div className="stage-box">
              <div className="stage-title">C9 Verification <span className="badge amber">Async</span></div>
              <div className="stage-metric"><span>Sampled</span><strong>{telemetry.c9Verification.sampledCount}</strong></div>
              <div className="stage-metric"><span>Failures</span><strong>{telemetry.c9Verification.failedCount}</strong></div>
              <div className="stage-metric">
                <span>Sampling Rate</span>
                <select
                  aria-label="C9 sampling rate"
                  value={telemetry.c9Verification.samplingRate}
                  onChange={(e) => updateSamplingRate(e.target.value)}
                  style={{ background: '#0f1625', color: '#eef3fb', border: '1px solid #23314c', borderRadius: 6, padding: '2px 6px', fontSize: '0.74rem' }}
                >
                  <option value={0.05}>5%</option>
                  <option value={0.1}>10%</option>
                  <option value={0.25}>25%</option>
                  <option value={0.5}>50%</option>
                  <option value={1}>100%</option>
                </select>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2>Shard Worker Load & C4 Static Schedule Cache Distribution</h2>
              <span className="badge">{telemetry.shards.length} Worker Threads</span>
            </div>
            {telemetry.shards.map((s) => {
              const maxJobs = Math.max(1, ...telemetry.shards.map((x) => x.jobsProcessed));
              const pct = (s.jobsProcessed / maxJobs) * 100;
              return (
                <div className="bar-row" key={s.shardId}>
                  <span style={{ width: 82, fontWeight: 600 }}>Shard #{s.shardId}</span>
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="mono" style={{ width: 255, textAlign: 'right', color: '#8fa3c2', fontSize: '0.76rem' }}>
                    {s.jobsProcessed} jobs · C4 {(s.c4Cache.hitRate * 100).toFixed(0)}% · {s.avgComputeMicros.toFixed(1)} µs
                  </span>
                </div>
              );
            })}
          </div>

          {telemetry.c9Verification.recentReports?.length > 0 && (
            <div className="card">
              <div className="card-header">
                <h2>C9 Recent Off-Hot-Path Exact Parity Audits</h2>
                <span className="badge teal">{telemetry.c9Verification.passedCount} Passed · {telemetry.c9Verification.failedCount} Failed</span>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Instrument</th>
                      <th>Val Date</th>
                      <th>Fast Dirty</th>
                      <th>Exact Dirty</th>
                      <th>|Δ Dirty|</th>
                      <th>|Δ YTM|</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {telemetry.c9Verification.recentReports.slice(0, 12).map((rep, idx) => (
                      <tr key={`${rep.pricingKey}-${idx}`}>
                        <td className="mono">{rep.instrumentId}</td>
                        <td className="mono">{rep.valuationDate}</td>
                        <td className="mono">{rep.fastDirty.toFixed(8)}</td>
                        <td className="mono">{rep.exactDirty.toFixed(8)}</td>
                        <td className="mono">{rep.dirtyError.toExponential(2)}</td>
                        <td className="mono">{rep.ytmError.toExponential(2)}</td>
                        <td>
                          <span className={`badge ${rep.passed ? 'teal' : 'rose'}`}>
                            {rep.passed ? 'PASS' : 'BREACH'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'snapshots' && (
        <div>
          <div className="card">
            <div className="card-header">
              <div>
                <h2>C5 Immutable Versioned Market Snapshots</h2>
                <p className="card-subtitle">Content-hashed yield curves replicated read-only to all shards; historical valuations stay pinned to their snapshot version.</p>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn-secondary" onClick={() => shockSnapshot(-50)} disabled={loading}>Publish -50 bps</button>
                <button className="btn-secondary" onClick={() => shockSnapshot(-25)} disabled={loading}>Publish -25 bps</button>
                <button className="btn-secondary" onClick={() => shockSnapshot(25)} disabled={loading}>Publish +25 bps</button>
                <button className="btn-secondary" onClick={() => shockSnapshot(50)} disabled={loading}>Publish +50 bps</button>
              </div>
            </div>

            {displayedSnap && (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, fontSize: '0.8rem', color: '#8fa3c2' }}>
                  <span>Previewing Snapshot: <strong className="mono" style={{ color: '#eef3fb' }}>{displayedSnap.snapshotVersion}</strong> ({displayedSnap.label})</span>
                  <span>As-Of: <strong className="mono" style={{ color: '#eef3fb' }}>{displayedSnap.asOfDate}</strong></span>
                </div>
                <YieldCurveChart curves={displayedSnap.curves} />
              </>
            )}

            <table>
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Label</th>
                  <th>As-Of Date</th>
                  <th>Content Hash</th>
                  <th>Curves</th>
                  <th>10Y USD_GOVT</th>
                </tr>
              </thead>
              <tbody>
                {snapshots.map((snap, idx) => {
                  const pt10 = snap.curves?.USD_GOVT?.find((p) => p.tenorYears === 10);
                  const isSelected = idx === selectedSnapIdx;
                  const isLatest = idx === snapshots.length - 1;
                  return (
                    <tr
                      key={snap.snapshotVersion}
                      onClick={() => setSelectedSnapIdx(idx)}
                      style={{ cursor: 'pointer', background: isSelected ? 'rgba(99, 102, 241, 0.1)' : undefined }}
                    >
                      <td>
                        <code className="mono">{snap.snapshotVersion}</code>
                        {isLatest && <span className="badge teal" style={{ marginLeft: 8 }}>Latest</span>}
                      </td>
                      <td>{snap.label}</td>
                      <td className="mono">{snap.asOfDate}</td>
                      <td><code className="mono">{snap.contentHash.slice(0, 12)}…</code></td>
                      <td>{Object.keys(snap.curves || {}).join(', ')}</td>
                      <td className="mono">{pt10 ? `${(pt10.zeroRate * 100).toFixed(3)}%` : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
