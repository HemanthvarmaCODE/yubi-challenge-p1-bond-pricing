import { createHash } from 'node:crypto';
import { parseISODate, DAY_COUNTS, ROLL_CONVENTIONS } from './day-count.js';

export const BOND_TYPES = new Set(['FIXED', 'ZERO_COUPON', 'STEP_UP', 'FLOATING', 'AMORTIZING']);
export const COMPOUNDING_MODES = new Set(['ANNUAL', 'SEMI_ANNUAL', 'QUARTERLY', 'MONTHLY', 'CONTINUOUS', 'SIMPLE']);

/**
 * Recursively canonicalize any JSON-serializable object (sorted keys, normalized numbers).
 */
export function canonicalizeValue(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') {
    return Object.is(val, -0) ? 0 : Number(val.toPrecision(15));
  }
  if (typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  const keys = Object.keys(val).sort();
  const out = {};
  for (const k of keys) {
    if (val[k] !== undefined) {
      out[k] = canonicalizeValue(val[k]);
    }
  }
  return out;
}

export function sha256Hex(obj) {
  const str = typeof obj === 'string' ? obj : JSON.stringify(canonicalizeValue(obj));
  return createHash('sha256').update(str).digest('hex');
}

/**
 * Validate and normalize a bond term sheet into a canonical form.
 */
export function normalizeTermSheet(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Term sheet must be a non-null object');
  }
  const instrumentId = String(raw.instrumentId || raw.isin || raw.id || '').trim();
  if (!instrumentId) {
    throw new Error('Term sheet requires instrumentId / isin / id');
  }

  const bondType = String(raw.bondType || 'FIXED').toUpperCase();
  if (!BOND_TYPES.has(bondType)) {
    throw new Error(`Unsupported bondType: ${bondType}`);
  }

  const issueDate = parseISODate(raw.issueDate).iso;
  const maturityDate = parseISODate(raw.maturityDate).iso;
  if (parseISODate(maturityDate).epochDays <= parseISODate(issueDate).epochDays) {
    throw new Error(`maturityDate (${maturityDate}) must be after issueDate (${issueDate})`);
  }

  const faceValue = raw.faceValue !== undefined ? Number(raw.faceValue) : 100;
  if (!Number.isFinite(faceValue) || faceValue <= 0) {
    throw new Error(`Invalid faceValue: ${raw.faceValue}`);
  }

  const frequency = bondType === 'ZERO_COUPON' ? 1 : Number(raw.frequency ?? 2);
  if (![1, 2, 4, 12].includes(frequency)) {
    throw new Error(`Coupon frequency must be 1, 2, 4, or 12; got ${frequency}`);
  }

  const couponRate = bondType === 'ZERO_COUPON' ? 0 : Number(raw.couponRate ?? 0);
  if (!Number.isFinite(couponRate) || couponRate < 0) {
    throw new Error(`Invalid couponRate: ${raw.couponRate}`);
  }

  const dayCount = String(raw.dayCount || 'ACT/ACT_ICMA').toUpperCase();
  if (!DAY_COUNTS.has(dayCount)) {
    throw new Error(`Unsupported dayCount: ${dayCount}`);
  }

  const rollConvention = String(raw.rollConvention || 'MODIFIED_FOLLOWING').toUpperCase();
  if (!ROLL_CONVENTIONS.has(rollConvention)) {
    throw new Error(`Unsupported rollConvention: ${rollConvention}`);
  }

  const calendar = String(raw.calendar || 'WEEKEND_ONLY').toUpperCase();
  const compounding = String(raw.compounding || (frequency === 1 ? 'ANNUAL' : frequency === 4 ? 'QUARTERLY' : frequency === 12 ? 'MONTHLY' : 'SEMI_ANNUAL')).toUpperCase();
  if (!COMPOUNDING_MODES.has(compounding)) {
    throw new Error(`Unsupported compounding mode: ${compounding}`);
  }

  const couponSteps = Array.isArray(raw.couponSteps)
    ? raw.couponSteps
        .map((s) => ({
          effectiveDate: parseISODate(s.effectiveDate).iso,
          couponRate: Number(s.couponRate)
        }))
        .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))
    : [];

  const amortizationSchedule = Array.isArray(raw.amortizationSchedule)
    ? raw.amortizationSchedule
        .map((a) => ({
          date: parseISODate(a.date).iso,
          principalPct: Number(a.principalPct)
        }))
        .sort((a, b) => a.date.localeCompare(b.date))
    : [];

  const callSchedule = Array.isArray(raw.callSchedule)
    ? raw.callSchedule
        .map((c) => ({
          callDate: parseISODate(c.callDate).iso,
          callPrice: Number(c.callPrice ?? 100)
        }))
        .sort((a, b) => a.callDate.localeCompare(b.callDate))
    : [];

  const normalized = {
    instrumentId,
    bondType,
    currency: String(raw.currency || 'USD').toUpperCase(),
    issueDate,
    maturityDate,
    firstCouponDate: raw.firstCouponDate ? parseISODate(raw.firstCouponDate).iso : null,
    penultimateCouponDate: raw.penultimateCouponDate ? parseISODate(raw.penultimateCouponDate).iso : null,
    faceValue,
    redemptionValue: raw.redemptionValue !== undefined ? Number(raw.redemptionValue) : faceValue,
    couponRate,
    frequency,
    dayCount,
    rollConvention,
    calendar,
    holidays: Array.isArray(raw.holidays) ? [...new Set(raw.holidays.map((d) => parseISODate(d).iso))].sort() : [],
    eomRule: Boolean(raw.eomRule),
    accrualAdjusted: Boolean(raw.accrualAdjusted),
    stubType: String(raw.stubType || 'SHORT_FRONT').toUpperCase(),
    compounding,
    paymentLagDays: Number(raw.paymentLagDays ?? 0),
    exDividendDays: Number(raw.exDividendDays ?? 0),
    curveId: String(raw.curveId || 'USD_GOVT'),
    referenceIndex: raw.referenceIndex ? String(raw.referenceIndex) : null,
    spreadBps: Number(raw.spreadBps ?? 0),
    floorRate: raw.floorRate !== undefined && raw.floorRate !== null ? Number(raw.floorRate) : null,
    capRate: raw.capRate !== undefined && raw.capRate !== null ? Number(raw.capRate) : null,
    couponSteps,
    amortizationSchedule,
    callSchedule
  };

  if (amortizationSchedule.length > 0) {
    const sumPct = amortizationSchedule.reduce((acc, s) => acc + s.principalPct, 0);
    if (Math.abs(sumPct - 100) > 1e-6) {
      throw new Error(`Amortization schedule percentages must sum to 100; got ${sumPct}`);
    }
  }

  return normalized;
}

export function computeTermSheetHash(normalizedTermSheet) {
  return sha256Hex(normalizedTermSheet);
}

export function computeCanonicalPricingKey({ termSheetHash, snapshotVersion, valuationDate, config }) {
  return sha256Hex({
    termSheetHash,
    snapshotVersion,
    valuationDate,
    config: {
      mode: config.mode || 'fast',
      yieldOverride: config.yieldOverride ?? null,
      spreadBps: config.spreadBps ?? 0,
      compounding: config.compounding ?? null,
      interpolation: config.interpolation || 'LOG_LINEAR_DF'
    }
  });
}
