import {
  parseISODate,
  addMonths,
  addDays,
  adjustBusinessDay,
  dayCountFraction
} from './day-count.js';
import { computeTermSheetHash } from './canonical.js';

/**
 * Generate unadjusted coupon period dates between issueDate and maturityDate.
 * Supports explicit firstCouponDate/penultimateCouponDate and SHORT_FRONT/LONG_FRONT/SHORT_BACK/LONG_BACK stubs.
 */
function generatePeriodDates(ts) {
  const issue = parseISODate(ts.issueDate);
  const maturity = parseISODate(ts.maturityDate);
  if (ts.bondType === 'ZERO_COUPON') {
    return [issue, maturity];
  }

  const stepMonths = 12 / ts.frequency;
  const dates = [];

  if (ts.stubType === 'SHORT_BACK' || ts.stubType === 'LONG_BACK') {
    // Forward generation from issueDate (or firstCouponDate)
    let cur = ts.firstCouponDate ? parseISODate(ts.firstCouponDate) : addMonths(issue, stepMonths, ts.eomRule);
    dates.push(issue);
    while (cur.epochDays < maturity.epochDays) {
      dates.push(cur);
      cur = addMonths(cur, stepMonths, ts.eomRule);
    }
    if (ts.stubType === 'LONG_BACK' && dates.length > 1) {
      const prev = dates[dates.length - 1];
      if (prev.epochDays < maturity.epochDays) {
        // Merge short back stub into previous period if not exact
        const nextExpected = addMonths(dates[dates.length - 2], stepMonths, ts.eomRule);
        if (nextExpected.epochDays !== maturity.epochDays) {
          dates.pop();
        }
      }
    }
    dates.push(maturity);
    return dates;
  }

  // Backward generation from maturityDate (default: SHORT_FRONT / LONG_FRONT)
  let cur = ts.penultimateCouponDate
    ? parseISODate(ts.penultimateCouponDate)
    : addMonths(maturity, -stepMonths, ts.eomRule);
  const rev = [maturity];

  const stopDate = ts.firstCouponDate ? parseISODate(ts.firstCouponDate) : issue;
  while (cur.epochDays > stopDate.epochDays) {
    rev.push(cur);
    cur = addMonths(cur, -stepMonths, ts.eomRule);
  }
  if (ts.firstCouponDate && stopDate.epochDays > issue.epochDays) {
    rev.push(stopDate);
  }
  if (ts.stubType === 'LONG_FRONT' && rev.length > 1) {
    const earliest = rev[rev.length - 1];
    if (earliest.epochDays > issue.epochDays) {
      const prevUnadj = addMonths(earliest, -stepMonths, ts.eomRule);
      if (prevUnadj.epochDays < issue.epochDays) {
        // Merge short front stub into the following period
        rev.pop();
      }
    }
  }
  rev.push(issue);
  rev.reverse();
  return rev;
}

function resolveCouponRateForDate(ts, periodStartIso) {
  if (ts.bondType === 'ZERO_COUPON') return 0;
  let rate = ts.couponRate;
  if (ts.bondType === 'STEP_UP' && ts.couponSteps.length > 0) {
    for (const step of ts.couponSteps) {
      if (periodStartIso >= step.effectiveDate) {
        rate = step.couponRate;
      }
    }
  }
  return rate;
}

/**
 * C4 Static Layer: Build deterministic cash-flow schedule from normalized term sheet.
 * Pure function of the term sheet (no market data or valuation date dependency).
 */
export function buildStaticSchedule(ts) {
  const customHolidays = ts.holidays && ts.holidays.length > 0 ? new Set(ts.holidays) : null;
  const unadjDates = generatePeriodDates(ts);
  const stepMonths = 12 / ts.frequency;

  // Build amortization map by date or remaining notional profile
  const amortEvents = ts.amortizationSchedule || [];
  let remainingPrincipal = ts.faceValue;

  const periods = [];
  let amortIdx = 0;

  for (let i = 0; i < unadjDates.length - 1; i++) {
    const unadjStart = unadjDates[i];
    const unadjEnd = unadjDates[i + 1];
    const isFirst = i === 0;
    const isLast = i === unadjDates.length - 2;

    const adjStart = isFirst
      ? unadjStart
      : adjustBusinessDay(unadjStart, ts.rollConvention, ts.calendar, customHolidays);
    const adjEnd = adjustBusinessDay(unadjEnd, ts.rollConvention, ts.calendar, customHolidays);

    const accrualStart = ts.accrualAdjusted ? adjStart : unadjStart;
    const accrualEnd = ts.accrualAdjusted ? adjEnd : unadjEnd;

    const payDate = ts.paymentLagDays > 0
      ? adjustBusinessDay(addDays(adjEnd, ts.paymentLagDays), ts.rollConvention, ts.calendar, customHolidays)
      : adjEnd;

    // Reference period for ACT/ACT_ICMA stubs
    let refStart = unadjStart;
    let refEnd = unadjEnd;
    if (ts.dayCount === 'ACT/ACT_ICMA') {
      if (isFirst) {
        const expectedStart = addMonths(unadjEnd, -stepMonths, ts.eomRule);
        if (expectedStart.epochDays !== unadjStart.epochDays) {
          // Front stub (short or long)
          refStart = expectedStart;
          refEnd = unadjEnd;
        }
      } else if (isLast) {
        const expectedEnd = addMonths(unadjStart, stepMonths, ts.eomRule);
        if (expectedEnd.epochDays !== unadjEnd.epochDays) {
          refStart = unadjStart;
          refEnd = expectedEnd;
        }
      }
    }

    const dcf = dayCountFraction(accrualStart, accrualEnd, ts.dayCount, {
      frequency: ts.frequency,
      refStart,
      refEnd,
      isTerminationDate: isLast
    });

    const baseCouponRate = resolveCouponRateForDate(ts, accrualStart.iso);

    // Compute principal amortization paid on this period end
    let principalPayment = 0;
    if (amortEvents.length > 0) {
      while (amortIdx < amortEvents.length && amortEvents[amortIdx].date <= unadjEnd.iso) {
        principalPayment += ts.redemptionValue * (amortEvents[amortIdx].principalPct / 100);
        amortIdx++;
      }
      if (isLast && remainingPrincipal - principalPayment > 1e-9) {
        principalPayment = remainingPrincipal;
      }
    } else if (ts.bondType === 'AMORTIZING') {
      // Equal straight-line amortization if no explicit schedule supplied
      const numPeriods = unadjDates.length - 1;
      principalPayment = isLast ? remainingPrincipal : ts.redemptionValue / numPeriods;
    } else if (isLast) {
      principalPayment = ts.redemptionValue;
    }

    const periodNotional = remainingPrincipal;
    remainingPrincipal = Math.max(0, remainingPrincipal - principalPayment);

    periods.push({
      index: i,
      accrualStart: accrualStart.iso,
      accrualStartDays: accrualStart.epochDays,
      accrualEnd: accrualEnd.iso,
      accrualEndDays: accrualEnd.epochDays,
      paymentDate: payDate.iso,
      paymentDays: payDate.epochDays,
      refStart: refStart.iso,
      refEnd: refEnd.iso,
      dcfNum: dcf.num.toString(),
      dcfDen: dcf.den.toString(),
      dcfValue: dcf.value,
      notional: periodNotional,
      fixedCouponRate: baseCouponRate,
      principalPayment,
      isStub: refStart.iso !== accrualStart.iso || refEnd.iso !== accrualEnd.iso
    });
  }

  return Object.freeze({
    termSheetHash: computeTermSheetHash(ts),
    termSheet: ts,
    periods: Object.freeze(periods.map((p) => Object.freeze(p)))
  });
}

/**
 * Bounded per-shard LRU cache for C4 Static Schedules.
 */
export class StaticScheduleCache {
  constructor(maxEntries = 4096) {
    this.maxEntries = maxEntries;
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  getOrBuild(termSheet, termSheetHash) {
    const key = termSheetHash || computeTermSheetHash(termSheet);
    if (this.map.has(key)) {
      const val = this.map.get(key);
      // Refresh LRU position
      this.map.delete(key);
      this.map.set(key, val);
      this.hits++;
      return { schedule: val, cacheHit: true };
    }
    this.misses++;
    const schedule = buildStaticSchedule(termSheet);
    if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      this.map.delete(oldestKey);
      this.evictions++;
    }
    this.map.set(key, schedule);
    return { schedule, cacheHit: false };
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      size: this.map.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      hitRate: total > 0 ? this.hits / total : 0
    };
  }
}
