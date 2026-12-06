import { parseISODate, dayCountFraction } from './day-count.js';
import { interpolateCurveRate } from './c5-snapshot.js';
import * as Dec from './exact-decimal.js';

function getCompoundingPeriodsPerYear(compounding) {
  switch (compounding) {
    case 'ANNUAL':
      return 1;
    case 'SEMI_ANNUAL':
      return 2;
    case 'QUARTERLY':
      return 4;
    case 'MONTHLY':
      return 12;
    case 'CONTINUOUS':
      return 0;
    case 'SIMPLE':
      return -1;
    default:
      return 2;
  }
}

function clampRate(rate, floorRate, capRate) {
  let r = rate;
  if (floorRate !== null && floorRate !== undefined) r = Math.max(r, floorRate);
  if (capRate !== null && capRate !== undefined) r = Math.min(r, capRate);
  return r;
}

/**
 * Build cash-flow vector and accrued interest as of valuationDate for a given schedule & snapshot.
 */
function prepareValuationFlows(schedule, snapshot, valuationDateIso) {
  const ts = schedule.termSheet;
  const valDate = parseISODate(valuationDateIso);
  const valDays = valDate.epochDays;

  if (valDays >= parseISODate(ts.maturityDate).epochDays) {
    return {
      matured: true,
      accruedInterest: 0,
      accruedExact: 0n,
      flows: []
    };
  }

  let accruedInterest = 0;
  let accruedExact = 0n;
  const flows = [];

  for (const p of schedule.periods) {
    // Resolve coupon rate (floating vs fixed/step-up)
    let couponRate = p.fixedCouponRate;
    if (ts.bondType === 'FLOATING') {
      const idxRate = ts.referenceIndex && snapshot.indexRates[ts.referenceIndex] !== undefined
        ? snapshot.indexRates[ts.referenceIndex]
        : 0;
      couponRate = clampRate(idxRate + (ts.spreadBps || 0) / 10000, ts.floorRate, ts.capRate);
    }

    const couponAmountFloat = p.notional * couponRate * p.dcfValue;
    const notionalExact = Dec.fromNumber(p.notional);
    const rateExact = Dec.fromNumber(couponRate);
    const dcfExact = Dec.fromRational(BigInt(p.dcfNum), BigInt(p.dcfDen));
    const couponAmountExact = Dec.mul(Dec.mul(notionalExact, rateExact), dcfExact);

    // Check if valuationDate falls inside this accrual period or its payment-lag window
    let isExDividend = false;
    if (valDays > p.accrualStartDays && valDays < p.accrualEndDays) {
      if (ts.exDividendDays > 0 && p.paymentDays - valDays <= ts.exDividendDays) {
        isExDividend = true;
        // Negative accrued rebate from valuationDate to period end
        const remDcf = dayCountFraction(valDate, p.accrualEnd, ts.dayCount, {
          frequency: ts.frequency,
          refStart: p.refStart,
          refEnd: p.refEnd,
          isTerminationDate: false
        });
        accruedInterest = -p.notional * couponRate * remDcf.value;
        const remDcfExact = Dec.fromRational(remDcf.num, remDcf.den);
        accruedExact = -Dec.mul(Dec.mul(notionalExact, rateExact), remDcfExact);
      } else {
        const accDcf = dayCountFraction(p.accrualStart, valDate, ts.dayCount, {
          frequency: ts.frequency,
          refStart: p.refStart,
          refEnd: p.refEnd,
          isTerminationDate: false
        });
        accruedInterest = p.notional * couponRate * accDcf.value;
        const accDcfExact = Dec.fromRational(accDcf.num, accDcf.den);
        accruedExact = Dec.mul(Dec.mul(notionalExact, rateExact), accDcfExact);
      }
    } else if (valDays >= p.accrualEndDays && valDays < p.paymentDays) {
      if (ts.exDividendDays > 0 && p.paymentDays - valDays <= ts.exDividendDays) {
        isExDividend = true;
      } else {
        accruedInterest += couponAmountFloat;
        accruedExact += couponAmountExact;
      }
    }

    if (p.paymentDays > valDays) {
      const daysDiff = p.paymentDays - valDays;
      const tFloat = daysDiff / 365;
      const tExact = Dec.fromRational(BigInt(daysDiff), 365n);
      const cfCouponFloat = isExDividend ? 0 : couponAmountFloat;
      const cfCouponExact = isExDividend ? 0n : couponAmountExact;
      const totalCfFloat = cfCouponFloat + p.principalPayment;
      const totalCfExact = cfCouponExact + Dec.fromNumber(p.principalPayment);

      if (totalCfFloat !== 0 || p.principalPayment !== 0) {
        flows.push({
          paymentDate: p.paymentDate,
          paymentDays: p.paymentDays,
          t: tFloat,
          tExact,
          daysDiff,
          couponAmount: cfCouponFloat,
          principalAmount: p.principalPayment,
          totalAmount: totalCfFloat,
          totalAmountExact: totalCfExact,
          couponRate
        });
      }
    }
  }

  return {
    matured: false,
    accruedInterest,
    accruedExact,
    flows
  };
}

// ---------------- FAST MODE (IEEE-754 Float64) ----------------

function discountFactorFast(t, y, m) {
  if (m === 0) return Math.exp(-y * t);
  if (m === -1) return 1 / (1 + y * t);
  return Math.pow(1 + y / m, -m * t);
}

function pvAndDerivsFast(flows, y, m) {
  let pv = 0;
  let d1 = 0; // dP/dy
  let d2 = 0; // d2P/dy2

  if (m === 0) {
    for (let i = 0; i < flows.length; i++) {
      const f = flows[i];
      const df = Math.exp(-y * f.t);
      const pvi = f.totalAmount * df;
      pv += pvi;
      d1 -= f.t * pvi;
      d2 += f.t * f.t * pvi;
    }
  } else if (m === -1) {
    for (let i = 0; i < flows.length; i++) {
      const f = flows[i];
      const denom = 1 + y * f.t;
      const pvi = f.totalAmount / denom;
      pv += pvi;
      d1 -= (f.t * pvi) / denom;
      d2 += (2 * f.t * f.t * pvi) / (denom * denom);
    }
  } else {
    const base = 1 + y / m;
    const invBase = 1 / base;
    for (let i = 0; i < flows.length; i++) {
      const f = flows[i];
      const df = Math.pow(base, -m * f.t);
      const pvi = f.totalAmount * df;
      pv += pvi;
      d1 -= f.t * pvi * invBase;
      d2 += f.t * (f.t + 1 / m) * pvi * invBase * invBase;
    }
  }
  return { pv, d1, d2 };
}

function solveYtmFast(flows, targetDirtyPrice, m, initialGuess = 0.05) {
  if (flows.length === 0 || targetDirtyPrice <= 0) return 0;

  let lo = m > 0 ? -m + 1e-4 : -0.95;
  let hi = 2.0;

  // Safeguarded Newton-Raphson with Bisection bracket
  let y = Math.max(lo + 1e-4, Math.min(hi - 1e-4, initialGuess));
  let fLo = pvAndDerivsFast(flows, lo, m).pv - targetDirtyPrice;
  let fHi = pvAndDerivsFast(flows, hi, m).pv - targetDirtyPrice;

  while (fHi > 0 && hi < 50) {
    hi *= 2;
    fHi = pvAndDerivsFast(flows, hi, m).pv - targetDirtyPrice;
  }

  for (let iter = 0; iter < 64; iter++) {
    const { pv, d1 } = pvAndDerivsFast(flows, y, m);
    const diff = pv - targetDirtyPrice;
    if (Math.abs(diff) < 1e-13) return y;

    if (diff > 0) {
      lo = y;
      fLo = diff;
    } else {
      hi = y;
      fHi = diff;
    }

    let nextY = Math.abs(d1) > 1e-14 ? y - diff / d1 : 0.5 * (lo + hi);
    if (!(nextY > lo && nextY < hi)) {
      nextY = 0.5 * (lo + hi);
    }
    if (Math.abs(nextY - y) < 1e-14) return nextY;
    y = nextY;
  }
  return y;
}

function priceFastMode(prepared, ts, snapshot, valuationDateIso, config) {
  const compounding = config.compounding || ts.compounding;
  const m = getCompoundingPeriodsPerYear(compounding);
  const spread = (config.spreadBps ?? ts.spreadBps ?? 0) / 10000;
  const interpMethod = config.interpolation || 'LOG_LINEAR_DF';

  let dirtyPrice = 0;
  let ytm = 0;
  let macaulayDuration = 0;
  let modifiedDuration = 0;
  let convexity = 0;
  let dv01 = 0;

  if (config.yieldOverride !== null && config.yieldOverride !== undefined) {
    ytm = Number(config.yieldOverride);
    const res = pvAndDerivsFast(prepared.flows, ytm, m);
    dirtyPrice = res.pv;
    if (dirtyPrice > 0) {
      modifiedDuration = -res.d1 / dirtyPrice;
      macaulayDuration = m > 0 ? modifiedDuration * (1 + ytm / m) : modifiedDuration;
      convexity = res.d2 / dirtyPrice;
      const pvUp = pvAndDerivsFast(prepared.flows, ytm + 0.00005, m).pv;
      const pvDn = pvAndDerivsFast(prepared.flows, ytm - 0.00005, m).pv;
      dv01 = pvDn - pvUp; // exact central 1bp price change
    }
  } else {
    const curve = snapshot.curves[ts.curveId];
    if (!curve) {
      throw new Error(`Curve "${ts.curveId}" not found in snapshot ${snapshot.snapshotVersion}`);
    }
    let avgRate = 0;
    let weightSum = 0;
    for (let i = 0; i < prepared.flows.length; i++) {
      const f = prepared.flows[i];
      const rZero = interpolateCurveRate(curve, f.t, interpMethod) + spread;
      const df = discountFactorFast(f.t, rZero, m);
      const pvi = f.totalAmount * df;
      dirtyPrice += pvi;
      avgRate += rZero * f.t * pvi;
      weightSum += f.t * pvi;
    }
    const guess = weightSum > 0 ? avgRate / weightSum : 0.05;
    ytm = solveYtmFast(prepared.flows, dirtyPrice, m, guess);
    const res = pvAndDerivsFast(prepared.flows, ytm, m);
    if (dirtyPrice > 0) {
      modifiedDuration = -res.d1 / dirtyPrice;
      macaulayDuration = m > 0 ? modifiedDuration * (1 + ytm / m) : modifiedDuration;
      convexity = res.d2 / dirtyPrice;
      const pvUp = pvAndDerivsFast(prepared.flows, ytm + 0.00005, m).pv;
      const pvDn = pvAndDerivsFast(prepared.flows, ytm - 0.00005, m).pv;
      dv01 = pvDn - pvUp;
    }
  }

  // Yield-to-Worst if callable
  let yieldToWorst = ytm;
  let worstWorkoutDate = ts.maturityDate;
  if (ts.callSchedule && ts.callSchedule.length > 0 && dirtyPrice > 0) {
    const valDays = parseISODate(valuationDateIso).epochDays;
    for (const callEvt of ts.callSchedule) {
      const callDays = parseISODate(callEvt.callDate).epochDays;
      if (callDays <= valDays) continue;
      const callFlows = [];
      for (const f of prepared.flows) {
        if (f.paymentDays < callDays) {
          callFlows.push(f);
        }
      }
      const lastPeriod = prepared.flows.find((f) => f.paymentDays >= callDays);
      const callT = (callDays - valDays) / 365;
      callFlows.push({
        t: callT,
        totalAmount: callEvt.callPrice + (lastPeriod ? lastPeriod.couponAmount : 0)
      });
      const ytc = solveYtmFast(callFlows, dirtyPrice, m, ytm);
      if (ytc < yieldToWorst) {
        yieldToWorst = ytc;
        worstWorkoutDate = callEvt.callDate;
      }
    }
  }

  const accruedInterest = prepared.accruedInterest;
  const cleanPrice = dirtyPrice - accruedInterest;

  return {
    mode: 'fast',
    cleanPrice,
    dirtyPrice,
    accruedInterest,
    ytm,
    yieldToWorst,
    worstWorkoutDate,
    macaulayDuration,
    modifiedDuration,
    convexity,
    dv01,
    cashflowsCount: prepared.flows.length
  };
}

// ---------------- EXACT MODE (BigInt 10^18 Fixed-Point Decimal) ----------------

function discountFactorExact(tExact, yExact, m) {
  if (m === 0) {
    return Dec.exp(-Dec.mul(yExact, tExact));
  }
  if (m === -1) {
    const denom = Dec.ONE + Dec.mul(yExact, tExact);
    return Dec.div(Dec.ONE, denom);
  }
  const mExact = BigInt(m) * Dec.SCALE;
  const base = Dec.ONE + Dec.div(yExact, mExact);
  const exp = -Dec.mul(mExact, tExact);
  return Dec.pow(base, exp);
}

function pvAndDerivsExact(flows, yExact, m) {
  let pv = 0n;
  let d1 = 0n;
  let d2 = 0n;
  const mExact = m > 0 ? BigInt(m) * Dec.SCALE : 0n;
  const invM = m > 0 ? Dec.div(Dec.ONE, mExact) : 0n;
  const base = m > 0 ? Dec.ONE + Dec.div(yExact, mExact) : Dec.ONE;

  for (let i = 0; i < flows.length; i++) {
    const f = flows[i];
    const df = discountFactorExact(f.tExact, yExact, m);
    const pvi = Dec.mul(f.totalAmountExact, df);
    pv += pvi;

    if (m === 0) {
      d1 -= Dec.mul(f.tExact, pvi);
      d2 += Dec.mul(Dec.mul(f.tExact, f.tExact), pvi);
    } else if (m === -1) {
      const denom = Dec.ONE + Dec.mul(yExact, f.tExact);
      const tOverD = Dec.div(f.tExact, denom);
      d1 -= Dec.mul(tOverD, pvi);
      d2 += 2n * Dec.mul(Dec.mul(tOverD, tOverD), pvi);
    } else {
      const tDivBase = Dec.div(f.tExact, base);
      d1 -= Dec.mul(tDivBase, pvi);
      const tPlusInvM = f.tExact + invM;
      const factor = Dec.div(Dec.mul(f.tExact, tPlusInvM), Dec.mul(base, base));
      d2 += Dec.mul(factor, pvi);
    }
  }
  return { pv, d1, d2 };
}

function solveYtmExact(flows, targetDirtyExact, m, initialGuessNum = 0.05) {
  if (flows.length === 0 || targetDirtyExact <= 0n) return 0n;
  let lo = m > 0 ? -BigInt(m) * Dec.SCALE + Dec.fromString('0.0001') : -Dec.fromString('0.95');
  let hi = Dec.fromString('2.0');
  const maxHi = Dec.fromString('50.0');
  while (pvAndDerivsExact(flows, hi, m).pv > targetDirtyExact && hi < maxHi) {
    hi *= 2n;
  }
  let y = Dec.fromNumber(initialGuessNum);
  if (y <= lo || y >= hi) y = (lo + hi) / 2n;

  const tol = 1000n; // 1e-15 in 10^18 scale
  for (let iter = 0; iter < 60; iter++) {
    const { pv, d1 } = pvAndDerivsExact(flows, y, m);
    const diff = pv - targetDirtyExact;
    if (Dec.abs(diff) <= tol) return y;

    if (diff > 0n) lo = y;
    else hi = y;

    let nextY;
    if (Dec.abs(d1) > Dec.fromString('0.000001')) {
      nextY = y - Dec.div(diff, d1);
    } else {
      nextY = (lo + hi) / 2n;
    }
    if (nextY <= lo || nextY >= hi) {
      nextY = (lo + hi) / 2n;
    }
    if (Dec.abs(nextY - y) <= tol) return nextY;
    y = nextY;
  }
  return y;
}

function priceExactMode(prepared, ts, snapshot, valuationDateIso, config) {
  const compounding = config.compounding || ts.compounding;
  const m = getCompoundingPeriodsPerYear(compounding);
  const spreadExact = Dec.div(Dec.fromNumber(config.spreadBps ?? ts.spreadBps ?? 0), Dec.fromNumber(10000));
  const interpMethod = config.interpolation || 'LOG_LINEAR_DF';

  let dirtyExact = 0n;
  let ytmExact = 0n;
  let macDurExact = 0n;
  let modDurExact = 0n;
  let convExact = 0n;
  let dv01Exact = 0n;

  const halfBp = Dec.fromString('0.00005');

  if (config.yieldOverride !== null && config.yieldOverride !== undefined) {
    ytmExact = Dec.fromNumber(Number(config.yieldOverride));
    const res = pvAndDerivsExact(prepared.flows, ytmExact, m);
    dirtyExact = res.pv;
    if (dirtyExact > 0n) {
      modDurExact = Dec.div(-res.d1, dirtyExact);
      macDurExact = m > 0 ? Dec.mul(modDurExact, Dec.ONE + Dec.div(ytmExact, BigInt(m) * Dec.SCALE)) : modDurExact;
      convExact = Dec.div(res.d2, dirtyExact);
      const pvUp = pvAndDerivsExact(prepared.flows, ytmExact + halfBp, m).pv;
      const pvDn = pvAndDerivsExact(prepared.flows, ytmExact - halfBp, m).pv;
      dv01Exact = pvDn - pvUp;
    }
  } else {
    const curve = snapshot.curves[ts.curveId];
    if (!curve) {
      throw new Error(`Curve "${ts.curveId}" not found in snapshot ${snapshot.snapshotVersion}`);
    }
    for (let i = 0; i < prepared.flows.length; i++) {
      const f = prepared.flows[i];
      const rZeroFloat = interpolateCurveRate(curve, f.t, interpMethod);
      const rZeroExact = Dec.fromNumber(rZeroFloat) + spreadExact;
      const df = discountFactorExact(f.tExact, rZeroExact, m);
      dirtyExact += Dec.mul(f.totalAmountExact, df);
    }
    ytmExact = solveYtmExact(prepared.flows, dirtyExact, m, 0.05);
    const res = pvAndDerivsExact(prepared.flows, ytmExact, m);
    if (dirtyExact > 0n) {
      modDurExact = Dec.div(-res.d1, dirtyExact);
      macDurExact = m > 0 ? Dec.mul(modDurExact, Dec.ONE + Dec.div(ytmExact, BigInt(m) * Dec.SCALE)) : modDurExact;
      convExact = Dec.div(res.d2, dirtyExact);
      const pvUp = pvAndDerivsExact(prepared.flows, ytmExact + halfBp, m).pv;
      const pvDn = pvAndDerivsExact(prepared.flows, ytmExact - halfBp, m).pv;
      dv01Exact = pvDn - pvUp;
    }
  }

  const accruedExact = prepared.accruedExact;
  const cleanExact = dirtyExact - accruedExact;

  // YTW in exact mode shares callable workout check using fast parity fallback or exact loop
  let yieldToWorst = Dec.toNumber(ytmExact);
  let worstWorkoutDate = ts.maturityDate;
  if (ts.callSchedule && ts.callSchedule.length > 0 && dirtyExact > 0n) {
    const valDays = parseISODate(valuationDateIso).epochDays;
    for (const callEvt of ts.callSchedule) {
      const callDays = parseISODate(callEvt.callDate).epochDays;
      if (callDays <= valDays) continue;
      const callFlows = prepared.flows.filter((f) => f.paymentDays < callDays);
      const lastPeriod = prepared.flows.find((f) => f.paymentDays >= callDays);
      const daysDiff = callDays - valDays;
      callFlows.push({
        tExact: Dec.fromRational(BigInt(daysDiff), 365n),
        totalAmountExact: Dec.fromNumber(callEvt.callPrice + (lastPeriod ? lastPeriod.couponAmount : 0))
      });
      const ytcExact = solveYtmExact(callFlows, dirtyExact, m, yieldToWorst);
      const ytcNum = Dec.toNumber(ytcExact);
      if (ytcNum < yieldToWorst) {
        yieldToWorst = ytcNum;
        worstWorkoutDate = callEvt.callDate;
      }
    }
  }

  return {
    mode: 'exact',
    cleanPrice: Dec.toNumber(cleanExact),
    dirtyPrice: Dec.toNumber(dirtyExact),
    accruedInterest: Dec.toNumber(accruedExact),
    ytm: Dec.toNumber(ytmExact),
    yieldToWorst,
    worstWorkoutDate,
    macaulayDuration: Dec.toNumber(macDurExact),
    modifiedDuration: Dec.toNumber(modDurExact),
    convexity: Dec.toNumber(convExact),
    dv01: Dec.toNumber(dv01Exact),
    exactStrings: {
      cleanPrice: Dec.toFixed(cleanExact, 12),
      dirtyPrice: Dec.toFixed(dirtyExact, 12),
      accruedInterest: Dec.toFixed(accruedExact, 12),
      ytm: Dec.toFixed(ytmExact, 12)
    },
    cashflowsCount: prepared.flows.length
  };
}

/**
 * C6 Pricing Core Entrypoint: Pure CPU-bound bond pricer.
 */
export function priceBond(schedule, snapshot, valuationDate, config = {}) {
  const ts = schedule.termSheet;
  const valIso = parseISODate(valuationDate).iso;
  const prepared = prepareValuationFlows(schedule, snapshot, valIso);

  if (prepared.matured) {
    return {
      mode: config.mode === 'exact' ? 'exact' : 'fast',
      matured: true,
      cleanPrice: 0,
      dirtyPrice: 0,
      accruedInterest: 0,
      ytm: 0,
      yieldToWorst: 0,
      worstWorkoutDate: ts.maturityDate,
      macaulayDuration: 0,
      modifiedDuration: 0,
      convexity: 0,
      dv01: 0,
      cashflowsCount: 0,
      valuationDate: valIso,
      snapshotVersion: snapshot.snapshotVersion,
      termSheetHash: schedule.termSheetHash
    };
  }

  const result = config.mode === 'exact'
    ? priceExactMode(prepared, ts, snapshot, valIso, config)
    : priceFastMode(prepared, ts, snapshot, valIso, config);

  return {
    ...result,
    matured: false,
    valuationDate: valIso,
    snapshotVersion: snapshot.snapshotVersion,
    termSheetHash: schedule.termSheetHash
  };
}
