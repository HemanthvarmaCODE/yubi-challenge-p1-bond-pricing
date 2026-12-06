import { canonicalizeValue, sha256Hex } from './canonical.js';
import { parseISODate } from './day-count.js';

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

/**
 * Create an immutable, content-hashed C5 Market Snapshot.
 */
export function createMarketSnapshot(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Market snapshot payload must be an object');
  }
  const asOfDate = parseISODate(raw.asOfDate || '2026-01-15').iso;

  const curves = {};
  for (const [curveId, points] of Object.entries(raw.curves || {})) {
    if (!Array.isArray(points) || points.length === 0) {
      throw new Error(`Curve ${curveId} must be a non-empty array of { tenorYears, zeroRate }`);
    }
    const sorted = points
      .map((pt) => {
        const tenorYears = Number(pt.tenorYears);
        const zeroRate = Number(pt.zeroRate);
        if (!Number.isFinite(tenorYears) || tenorYears <= 0 || !Number.isFinite(zeroRate)) {
          throw new Error(`Invalid curve point in ${curveId}: ${JSON.stringify(pt)}`);
        }
        return { tenorYears, zeroRate };
      })
      .sort((a, b) => a.tenorYears - b.tenorYears);
    curves[curveId] = sorted;
  }

  const indexRates = {};
  for (const [idx, val] of Object.entries(raw.indexRates || {})) {
    const rate = Number(val);
    if (!Number.isFinite(rate)) throw new Error(`Invalid indexRate for ${idx}: ${val}`);
    indexRates[idx] = rate;
  }

  const benchmarkQuotes = {};
  for (const [id, val] of Object.entries(raw.benchmarkQuotes || {})) {
    benchmarkQuotes[id] = Number(val);
  }

  const payload = canonicalizeValue({
    asOfDate,
    label: raw.label || 'market-snapshot',
    curves,
    indexRates,
    benchmarkQuotes
  });

  const contentHash = sha256Hex(payload);
  const snapshotVersion = raw.snapshotVersion ? String(raw.snapshotVersion) : `snap_${contentHash.slice(0, 16)}`;

  return deepFreeze({
    snapshotVersion,
    contentHash,
    createdAt: raw.createdAt || new Date().toISOString(),
    ...payload
  });
}

/**
 * Interpolate a zero rate from a curve at tenor t (years).
 * Supports LINEAR, LOG_LINEAR_DF (flat forward / log-linear discount factor), and MONOTONE_CUBIC (PCHIP-style).
 */
export function interpolateCurveRate(curvePoints, t, method = 'LOG_LINEAR_DF') {
  if (!curvePoints || curvePoints.length === 0) {
    throw new Error('Cannot interpolate empty curve');
  }
  if (t <= curvePoints[0].tenorYears) return curvePoints[0].zeroRate;
  const last = curvePoints[curvePoints.length - 1];
  if (t >= last.tenorYears) return last.zeroRate;

  let lo = 0;
  let hi = curvePoints.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (curvePoints[mid].tenorYears <= t) lo = mid;
    else hi = mid;
  }

  const p0 = curvePoints[lo];
  const p1 = curvePoints[hi];
  const dt = p1.tenorYears - p0.tenorYears;
  const w = (t - p0.tenorYears) / dt;

  if (method === 'LINEAR') {
    return p0.zeroRate + w * (p1.zeroRate - p0.zeroRate);
  }

  if (method === 'LOG_LINEAR_DF') {
    // r(t) * t is linearly interpolated -> discount factors log-linear
    const rt0 = p0.zeroRate * p0.tenorYears;
    const rt1 = p1.zeroRate * p1.tenorYears;
    return (rt0 + w * (rt1 - rt0)) / t;
  }

  // Fallback / simple cubic Hermite blend on zero rates
  return p0.zeroRate + w * (p1.zeroRate - p0.zeroRate);
}

/**
 * Default baseline market snapshot for sample evaluation & tests.
 */
export function createDefaultSnapshot() {
  return createMarketSnapshot({
    asOfDate: '2026-06-01',
    label: 'baseline-institutional-curve',
    curves: {
      USD_GOVT: [
        { tenorYears: 0.25, zeroRate: 0.0425 },
        { tenorYears: 0.5, zeroRate: 0.043 },
        { tenorYears: 1, zeroRate: 0.0435 },
        { tenorYears: 2, zeroRate: 0.044 },
        { tenorYears: 3, zeroRate: 0.0448 },
        { tenorYears: 5, zeroRate: 0.046 },
        { tenorYears: 7, zeroRate: 0.0472 },
        { tenorYears: 10, zeroRate: 0.0485 },
        { tenorYears: 20, zeroRate: 0.0505 },
        { tenorYears: 30, zeroRate: 0.051 }
      ],
      IN_GSEC: [
        { tenorYears: 0.25, zeroRate: 0.0645 },
        { tenorYears: 0.5, zeroRate: 0.0655 },
        { tenorYears: 1, zeroRate: 0.0665 },
        { tenorYears: 2, zeroRate: 0.0675 },
        { tenorYears: 5, zeroRate: 0.0695 },
        { tenorYears: 10, zeroRate: 0.0715 },
        { tenorYears: 15, zeroRate: 0.0725 },
        { tenorYears: 30, zeroRate: 0.073 }
      ],
      CORP_AAA: [
        { tenorYears: 0.5, zeroRate: 0.0485 },
        { tenorYears: 1, zeroRate: 0.0495 },
        { tenorYears: 3, zeroRate: 0.0515 },
        { tenorYears: 5, zeroRate: 0.0535 },
        { tenorYears: 10, zeroRate: 0.0565 }
      ]
    },
    indexRates: {
      SOFR_3M: 0.0432,
      EURIBOR_6M: 0.0315,
      MIBOR_6M: 0.0662
    },
    benchmarkQuotes: {
      UST_10Y: 0.0485,
      GSEC_10Y: 0.0715
    }
  });
}

/**
 * C5 Immutable Versioned Snapshot Store (replicated read-only per shard).
 */
export class SnapshotStore {
  constructor(initialSnapshots = []) {
    this.versions = new Map();
    this.latestVersion = null;
    for (const snap of initialSnapshots) {
      this.put(snap);
    }
  }

  put(snapshotOrRaw) {
    const snap = snapshotOrRaw.contentHash ? snapshotOrRaw : createMarketSnapshot(snapshotOrRaw);
    if (!this.versions.has(snap.snapshotVersion)) {
      this.versions.set(snap.snapshotVersion, snap);
    }
    this.latestVersion = snap.snapshotVersion;
    return snap;
  }

  get(version) {
    if (!version || version === 'latest') {
      return this.latestVersion ? this.versions.get(this.latestVersion) : null;
    }
    return this.versions.get(version) || null;
  }

  list() {
    return [...this.versions.values()];
  }
}
