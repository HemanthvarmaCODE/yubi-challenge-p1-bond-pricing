import { normalizeTermSheet } from '../engine/canonical.js';

export function getSampleCatalog() {
  return [
    normalizeTermSheet({
      instrumentId: 'UST-4.625-2031',
      bondType: 'FIXED',
      currency: 'USD',
      issueDate: '2021-05-15',
      maturityDate: '2031-05-15',
      faceValue: 100,
      couponRate: 0.04625,
      frequency: 2,
      dayCount: 'ACT/ACT_ICMA',
      rollConvention: 'MODIFIED_FOLLOWING',
      calendar: 'US_NYSE',
      eomRule: true,
      curveId: 'USD_GOVT',
      spreadBps: 5
    }),
    normalizeTermSheet({
      instrumentId: 'GOI-7.18-2033',
      bondType: 'FIXED',
      currency: 'INR',
      issueDate: '2023-08-14',
      maturityDate: '2033-08-14',
      faceValue: 100,
      couponRate: 0.0718,
      frequency: 2,
      dayCount: '30/360_US',
      rollConvention: 'MODIFIED_FOLLOWING',
      calendar: 'IN_MUMBAI',
      curveId: 'IN_GSEC',
      spreadBps: 0
    }),
    normalizeTermSheet({
      instrumentId: 'CORP-STEPUP-2030',
      bondType: 'STEP_UP',
      currency: 'USD',
      issueDate: '2024-01-15',
      maturityDate: '2030-01-15',
      faceValue: 100,
      couponRate: 0.042,
      frequency: 2,
      dayCount: '30E/360',
      rollConvention: 'FOLLOWING',
      calendar: 'TARGET',
      curveId: 'CORP_AAA',
      spreadBps: 45,
      couponSteps: [
        { effectiveDate: '2024-01-15', couponRate: 0.042 },
        { effectiveDate: '2026-07-15', couponRate: 0.05 },
        { effectiveDate: '2028-07-15', couponRate: 0.058 }
      ]
    }),
    normalizeTermSheet({
      instrumentId: 'FRN-SOFR-2029',
      bondType: 'FLOATING',
      currency: 'USD',
      issueDate: '2025-03-01',
      maturityDate: '2029-03-01',
      faceValue: 100,
      couponRate: 0,
      frequency: 4,
      dayCount: 'ACT/360',
      rollConvention: 'MODIFIED_FOLLOWING',
      calendar: 'US_NYSE',
      curveId: 'USD_GOVT',
      referenceIndex: 'SOFR_3M',
      spreadBps: 115,
      floorRate: 0.025,
      capRate: 0.075
    }),
    normalizeTermSheet({
      instrumentId: 'INFRA-AMORT-2032',
      bondType: 'AMORTIZING',
      currency: 'INR',
      issueDate: '2024-04-01',
      maturityDate: '2032-04-01',
      faceValue: 100,
      couponRate: 0.076,
      frequency: 2,
      dayCount: 'ACT/ACT_ISDA',
      rollConvention: 'MODIFIED_FOLLOWING',
      calendar: 'IN_MUMBAI',
      curveId: 'IN_GSEC',
      spreadBps: 85,
      amortizationSchedule: [
        { date: '2028-04-01', principalPct: 25 },
        { date: '2030-04-01', principalPct: 35 },
        { date: '2032-04-01', principalPct: 40 }
      ]
    }),
    normalizeTermSheet({
      instrumentId: 'STRIPS-ZERO-2035',
      bondType: 'ZERO_COUPON',
      currency: 'USD',
      issueDate: '2020-06-01',
      maturityDate: '2035-06-01',
      faceValue: 100,
      couponRate: 0,
      frequency: 1,
      dayCount: 'ACT/365F',
      rollConvention: 'UNADJUSTED',
      calendar: 'NONE',
      curveId: 'USD_GOVT',
      spreadBps: 0
    }),
    normalizeTermSheet({
      instrumentId: 'CALLABLE-CORP-2034',
      bondType: 'FIXED',
      currency: 'USD',
      issueDate: '2024-06-01',
      maturityDate: '2034-06-01',
      faceValue: 100,
      couponRate: 0.0625,
      frequency: 2,
      dayCount: '30/360_US',
      rollConvention: 'MODIFIED_FOLLOWING',
      calendar: 'US_NYSE',
      curveId: 'CORP_AAA',
      spreadBps: 60,
      callSchedule: [
        { callDate: '2028-06-01', callPrice: 102 },
        { callDate: '2030-06-01', callPrice: 101 },
        { callDate: '2032-06-01', callPrice: 100 }
      ]
    })
  ];
}

/**
 * Deterministic PRNG (Mulberry32) for reproducible out-of-sample stress workloads.
 */
function createPrng(seed = 4202026) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generate N dynamic bond term sheets across varied conventions & structures.
 */
export function generateDynamicInstruments(count = 120, seed = 1337) {
  const rand = createPrng(seed);
  const baseCatalog = getSampleCatalog();
  const instruments = [...baseCatalog];
  const dayCounts = ['ACT/ACT_ICMA', 'ACT/ACT_ISDA', 'ACT/360', 'ACT/365F', '30/360_US', '30E/360', '30E/360_ISDA'];
  const calendars = ['US_NYSE', 'TARGET', 'IN_MUMBAI', 'WEEKEND_ONLY'];
  const curves = ['USD_GOVT', 'IN_GSEC', 'CORP_AAA'];
  const freqs = [1, 2, 4];

  for (let i = baseCatalog.length; i < count; i++) {
    const startYear = 2020 + Math.floor(rand() * 5);
    const tenorYears = 2 + Math.floor(rand() * 18);
    const month = 1 + Math.floor(rand() * 12);
    const day = 1 + Math.floor(rand() * 27);
    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    const issueDate = `${startYear}-${mm}-${dd}`;
    const maturityDate = `${startYear + tenorYears}-${mm}-${dd}`;
    const isZero = rand() < 0.12;
    const isFloating = !isZero && rand() < 0.15;
    const isAmort = !isZero && !isFloating && rand() < 0.15;

    instruments.push(
      normalizeTermSheet({
        instrumentId: `DYN-BOND-${String(i).padStart(4, '0')}`,
        bondType: isZero ? 'ZERO_COUPON' : isFloating ? 'FLOATING' : isAmort ? 'AMORTIZING' : 'FIXED',
        currency: rand() < 0.5 ? 'USD' : 'INR',
        issueDate,
        maturityDate,
        faceValue: 100,
        couponRate: isZero || isFloating ? 0 : Number((0.03 + rand() * 0.06).toFixed(4)),
        frequency: isZero ? 1 : freqs[Math.floor(rand() * freqs.length)],
        dayCount: dayCounts[Math.floor(rand() * dayCounts.length)],
        rollConvention: 'MODIFIED_FOLLOWING',
        calendar: calendars[Math.floor(rand() * calendars.length)],
        curveId: curves[Math.floor(rand() * curves.length)],
        referenceIndex: isFloating ? 'SOFR_3M' : null,
        spreadBps: Math.round(rand() * 180)
      })
    );
  }
  return instruments;
}

/**
 * Generate a 10,000-request realistic institutional burst with hot-instrument skew,
 * dual lanes (interactive + bulk), and per-customer elasticity profiles.
 */
export function generateBurstWorkload(requestCount = 10000, instruments = null, seed = 2026) {
  const rand = createPrng(seed);
  const universe = instruments || generateDynamicInstruments(120, seed);
  const models = ['isoelastic', 'linear', 'logistic'];
  const valDates = ['2026-06-01', '2026-06-01', '2026-06-01', '2026-06-02'];
  const settleDates = ['2026-06-01', '2026-06-02', '2026-06-03'];

  const requests = new Array(requestCount);
  for (let i = 0; i < requestCount; i++) {
    // Power-law skew: ~60% of requests target top 10 hot instruments (mimics benchmark & primary issues)
    let inst;
    if (rand() < 0.6) {
      inst = universe[Math.floor(Math.pow(rand(), 2.2) * Math.min(12, universe.length))];
    } else {
      inst = universe[Math.floor(rand() * universe.length)];
    }

    const valDate = valDates[Math.floor(rand() * valDates.length)];
    const settleDate = settleDates[Math.floor(rand() * settleDates.length)];
    const lane = i % 10 === 0 ? 'interactive' : 'bulk';
    const qty = Math.round((10 + rand() * 990) * 100) / 100;

    requests[i] = {
      requestId: `req-${i}`,
      customerId: `CUST-${String(1 + (i % 450)).padStart(4, '0')}`,
      lane,
      termSheet: inst,
      valuationDate: valDate,
      settlementDate: settleDate,
      quantity: qty,
      demandParams: {
        model: models[i % models.length],
        baseQuantity: qty,
        referencePrice: 100,
        priceElasticity: -1.2 - (i % 5) * 0.25,
        maxQuantity: qty * 2.2,
        steepness: 10
      },
      config: {
        mode: 'fast',
        spreadBps: inst.spreadBps
      }
    };
  }
  return requests;
}
