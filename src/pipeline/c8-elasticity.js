import { parseISODate } from '../engine/day-count.js';

/**
 * C8 Per-Customer Layer:
 * - Pure, parallelizable customer-level projection over shared C7 pricing results
 * - Handles customer quantity, settlement date carry/accrued adjustment, position risk,
 *   and Price Elasticity of Demand modeling (isoelastic, linear, logistic).
 */

function evaluateDemandModel(price, ytm, modDuration, params) {
  const model = params.model || 'isoelastic';
  const q0 = params.baseQuantity > 0 ? params.baseQuantity : 1;
  const p0 = params.referencePrice > 0 ? params.referencePrice : price;
  const epsP = Number.isFinite(params.priceElasticity) ? params.priceElasticity : -1.5;

  let projectedDemand = q0;
  let pointPriceElasticity = epsP;

  if (price > 0 && p0 > 0) {
    if (model === 'linear') {
      const ratio = (price - p0) / p0;
      const factor = Math.max(0, 1 + epsP * ratio);
      projectedDemand = q0 * factor;
      pointPriceElasticity = factor > 0 ? (epsP * (price / p0)) / factor : 0;
    } else if (model === 'logistic') {
      const qMax = params.maxQuantity > 0 ? params.maxQuantity : q0 * 2;
      const k = params.steepness > 0 ? params.steepness : 12;
      const exponent = Math.max(-50, Math.min(50, k * ((price - p0) / p0)));
      const sig = 1 / (1 + Math.exp(exponent));
      projectedDemand = qMax * sig;
      pointPriceElasticity = -k * (price / p0) * (1 - sig);
    } else {
      // isoelastic: Q(P) = Q0 * (P / P0)^epsP
      const rel = Math.max(1e-6, price / p0);
      projectedDemand = q0 * Math.pow(rel, epsP);
      pointPriceElasticity = epsP;
    }
  }

  // Linked yield elasticity: eps_y = dQ/Q / (dy/y) approx -eps_P * D_mod * y
  const yieldElasticity = -pointPriceElasticity * modDuration * ytm;
  const demandDeltaPct = q0 > 0 ? ((projectedDemand - q0) / q0) * 100 : 0;

  return {
    model,
    baseQuantity: q0,
    referencePrice: p0,
    projectedDemandQuantity: projectedDemand,
    demandDeltaPct,
    pointPriceElasticity,
    yieldElasticity,
    expectedNotionalValue: (projectedDemand * price) / 100
  };
}

export function applyCustomerLayer(sharedResult, customerReq, termSheet) {
  const face = termSheet.faceValue || 100;
  const quantity = customerReq.quantity ?? 1;
  const scaleFactor = quantity * (face / 100);

  // Settlement date carry adjustment if customer settlementDate != shared valuationDate
  const valDays = parseISODate(sharedResult.valuationDate).epochDays;
  const settleDays = parseISODate(customerReq.settlementDate || sharedResult.valuationDate).epochDays;
  const settleDeltaDays = settleDays - valDays;

  let settlementDirtyPrice = sharedResult.dirtyPrice;
  let settlementAccrued = sharedResult.accruedInterest;
  let settlementCleanPrice = sharedResult.cleanPrice;

  if (settleDeltaDays !== 0 && !sharedResult.matured) {
    // Forward carry at YTM over settleDeltaDays / 365
    const dt = settleDeltaDays / 365;
    const forwardFactor = Math.exp(sharedResult.ytm * dt);
    const couponCarry = (termSheet.couponRate * face * dt);
    settlementDirtyPrice = sharedResult.dirtyPrice * forwardFactor;
    settlementAccrued = sharedResult.accruedInterest + couponCarry;
    settlementCleanPrice = settlementDirtyPrice - settlementAccrued;
  }

  const positionCleanValue = (settlementCleanPrice / face) * (quantity * face);
  const positionDirtyValue = (settlementDirtyPrice / face) * (quantity * face);
  const positionAccruedValue = (settlementAccrued / face) * (quantity * face);
  const positionDV01 = sharedResult.dv01 * scaleFactor;
  const positionConvexityValue = (sharedResult.convexity * positionDirtyValue) / 100;

  let elasticity = null;
  if (customerReq.demandParams) {
    elasticity = evaluateDemandModel(
      settlementDirtyPrice,
      sharedResult.ytm,
      sharedResult.modifiedDuration,
      customerReq.demandParams
    );

    if (customerReq.demandParams.includeCurve) {
      const shocksBps = [-50, -25, -10, 0, 10, 25, 50];
      elasticity.demandCurve = shocksBps.map((bps) => {
        const dy = bps / 10000;
        // Second-order Taylor price approximation using exact Duration & Convexity
        const pctChange = -sharedResult.modifiedDuration * dy + 0.5 * sharedResult.convexity * dy * dy;
        const shockedPrice = Math.max(0.01, settlementDirtyPrice * (1 + pctChange));
        const shockedYtm = sharedResult.ytm + dy;
        const evalPt = evaluateDemandModel(
          shockedPrice,
          shockedYtm,
          sharedResult.modifiedDuration,
          customerReq.demandParams
        );
        return {
          yieldShockBps: bps,
          shockedYield: shockedYtm,
          shockedDirtyPrice: shockedPrice,
          projectedQuantity: evalPt.projectedDemandQuantity,
          expectedNotionalValue: evalPt.expectedNotionalValue,
          pointPriceElasticity: evalPt.pointPriceElasticity
        };
      });
    }
  }

  return {
    requestId: customerReq.requestId,
    customerId: customerReq.customerId,
    instrumentId: termSheet.instrumentId,
    valuationDate: sharedResult.valuationDate,
    settlementDate: customerReq.settlementDate || sharedResult.valuationDate,
    settlementDeltaDays: settleDeltaDays,
    snapshotVersion: sharedResult.snapshotVersion,
    pricingKey: sharedResult.pricingKey,
    quantity,
    unitMetrics: {
      mode: sharedResult.mode,
      cleanPrice: settlementCleanPrice,
      dirtyPrice: settlementDirtyPrice,
      accruedInterest: settlementAccrued,
      ytm: sharedResult.ytm,
      yieldToWorst: sharedResult.yieldToWorst,
      worstWorkoutDate: sharedResult.worstWorkoutDate,
      macaulayDuration: sharedResult.macaulayDuration,
      modifiedDuration: sharedResult.modifiedDuration,
      convexity: sharedResult.convexity,
      dv01: sharedResult.dv01
    },
    position: {
      notionalFace: quantity * face,
      marketValueClean: positionCleanValue,
      marketValueDirty: positionDirtyValue,
      accruedValue: positionAccruedValue,
      positionDV01,
      positionConvexityValue
    },
    elasticity
  };
}
