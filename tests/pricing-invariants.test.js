import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTermSheet } from '../src/engine/canonical.js';
import { buildStaticSchedule } from '../src/engine/c4-static-schedule.js';
import { createDefaultSnapshot } from '../src/engine/c5-snapshot.js';
import { priceBond } from '../src/engine/c6-pricing-core.js';
import { getSampleCatalog } from '../src/data/sample-workload.js';

describe('C6 Bond Pricing Core Invariants & Edge Cases', () => {
  const snapshot = createDefaultSnapshot();
  const catalog = getSampleCatalog();

  it('maintains Clean + Accrued == Dirty and Fast vs Exact parity (< 1e-9) across all instrument types', () => {
    for (const ts of catalog) {
      const sched = buildStaticSchedule(ts);
      const fast = priceBond(sched, snapshot, '2026-06-01', { mode: 'fast', spreadBps: ts.spreadBps });
      const exact = priceBond(sched, snapshot, '2026-06-01', { mode: 'exact', spreadBps: ts.spreadBps });

      assert.ok(Math.abs((fast.cleanPrice + fast.accruedInterest) - fast.dirtyPrice) < 1e-11);
      assert.ok(Math.abs((exact.cleanPrice + exact.accruedInterest) - exact.dirtyPrice) < 1e-11);
      assert.ok(Math.abs(fast.dirtyPrice - exact.dirtyPrice) < 1e-9, `Dirty parity failed for ${ts.instrumentId}`);
      assert.ok(Math.abs(fast.cleanPrice - exact.cleanPrice) < 1e-9, `Clean parity failed for ${ts.instrumentId}`);
      assert.ok(Math.abs(fast.ytm - exact.ytm) < 1e-9, `YTM parity failed for ${ts.instrumentId}`);
    }
  });

  it('satisfies YTM round-trip PV identity when priced off a non-flat zero curve', () => {
    const ts = catalog[0]; // UST fixed bond
    const sched = buildStaticSchedule(ts);
    const curvePriced = priceBond(sched, snapshot, '2026-06-01', { mode: 'fast', spreadBps: ts.spreadBps });
    const ytmPriced = priceBond(sched, snapshot, '2026-06-01', {
      mode: 'fast',
      yieldOverride: curvePriced.ytm
    });

    assert.ok(Math.abs(curvePriced.dirtyPrice - ytmPriced.dirtyPrice) < 1e-10);
    assert.ok(Math.abs(curvePriced.cleanPrice - ytmPriced.cleanPrice) < 1e-10);
  });

  it('enforces strict price-yield monotonicity, positive duration, positive convexity, and DV01 parity', () => {
    for (const ts of catalog) {
      const sched = buildStaticSchedule(ts);
      const baseY = 0.055;
      const pLow = priceBond(sched, snapshot, '2026-06-01', { mode: 'fast', yieldOverride: baseY - 0.005 });
      const pMid = priceBond(sched, snapshot, '2026-06-01', { mode: 'fast', yieldOverride: baseY });
      const pHigh = priceBond(sched, snapshot, '2026-06-01', { mode: 'fast', yieldOverride: baseY + 0.005 });

      assert.ok(pLow.dirtyPrice > pMid.dirtyPrice, `${ts.instrumentId} price must decrease as yield rises`);
      assert.ok(pMid.dirtyPrice > pHigh.dirtyPrice, `${ts.instrumentId} price must decrease as yield rises`);
      assert.ok(pMid.modifiedDuration > 0);
      assert.ok(pMid.macaulayDuration >= pMid.modifiedDuration || ts.compounding === 'CONTINUOUS');
      assert.ok(pMid.convexity > 0);

      // Analytical ModDur * Dirty * 1e-4 vs central 1bp DV01 parity
      const analyticalDv01 = pMid.modifiedDuration * pMid.dirtyPrice * 1e-4;
      assert.ok(Math.abs(pMid.dv01 - analyticalDv01) < 1e-6);
    }
  });

  it('handles adversarial edge cases: negative yields, distressed 150% yield, ex-dividend, and matured bonds', () => {
    const fixedTs = normalizeTermSheet({
      instrumentId: 'EDGE-EXDIV',
      bondType: 'FIXED',
      issueDate: '2024-01-15',
      maturityDate: '2028-01-15',
      couponRate: 0.06,
      frequency: 2,
      dayCount: 'ACT/ACT_ICMA',
      exDividendDays: 7,
      calendar: 'NONE'
    });
    const sched = buildStaticSchedule(fixedTs);

    // 1. Ex-dividend window (5 days before 2026-07-15 coupon) -> negative accrued interest
    const exDiv = priceBond(sched, snapshot, '2026-07-10', { mode: 'fast', yieldOverride: 0.05 });
    assert.ok(exDiv.accruedInterest < 0, 'Ex-dividend accrued interest must be negative');
    assert.ok(Math.abs((exDiv.cleanPrice + exDiv.accruedInterest) - exDiv.dirtyPrice) < 1e-11);

    // 2. Negative yield environment (-0.75%)
    const negYield = priceBond(sched, snapshot, '2026-06-01', { mode: 'exact', yieldOverride: -0.0075 });
    assert.ok(negYield.dirtyPrice > 100);
    assert.ok(negYield.convexity > 0);

    // 3. Distressed deep-discount yield (150%)
    const distressed = priceBond(sched, snapshot, '2026-06-01', { mode: 'fast', yieldOverride: 1.5 });
    assert.ok(distressed.dirtyPrice > 0 && distressed.dirtyPrice < 40);

    // 4. Matured bond on/after maturityDate
    const matured = priceBond(sched, snapshot, '2028-01-15', { mode: 'fast', yieldOverride: 0.05 });
    assert.equal(matured.matured, true);
    assert.equal(matured.dirtyPrice, 0);
  });

  it('computes Yield-to-Worst <= YTM on callable bonds', () => {
    const callable = catalog.find((c) => c.instrumentId === 'CALLABLE-CORP-2034');
    const sched = buildStaticSchedule(callable);
    // Low yield -> bond trades above call price -> YTW strictly below YTM
    const res = priceBond(sched, snapshot, '2026-06-01', { mode: 'fast', yieldOverride: 0.03 });
    assert.ok(res.yieldToWorst <= res.ytm);
    assert.ok(res.yieldToWorst < res.ytm);
  });
});
