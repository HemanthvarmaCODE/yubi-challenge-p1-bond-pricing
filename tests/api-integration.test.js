import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../src/server.js';

describe('Express 5 REST API Integration & Error Handling', () => {
  it('serves health, instruments, single pricing with schedule & elasticity, batch isolation, snapshots, and sampling APIs', async () => {
    const { app, orchestrator } = await createAppServer({ shardCount: 2, verificationSamplingRate: 0.2 });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address();
      const base = `http://127.0.0.1:${addr.port}`;

      // 1. Health & UI static asset check
      const healthRes = await fetch(`${base}/api/v1/health`);
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.status, 'ok');
      assert.equal(health.shards, 2);

      // 2. Instruments catalog
      const instRes = await fetch(`${base}/api/v1/instruments`);
      assert.equal(instRes.status, 200);
      const instBody = await instRes.json();
      assert.ok(instBody.count >= 7);
      const firstInst = instBody.instruments[0];

      // 3. Single price with schedule + elasticity curve
      const priceRes = await fetch(`${base}/api/v1/price`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: 'INT-TEST-1',
          instrumentId: firstInst.instrumentId,
          valuationDate: '2026-06-01',
          settlementDate: '2026-06-02',
          quantity: 100,
          includeSchedule: true,
          demandParams: {
            model: 'isoelastic',
            baseQuantity: 100,
            referencePrice: 100,
            priceElasticity: -1.6,
            includeCurve: true
          },
          config: { mode: 'exact' }
        })
      });
      assert.equal(priceRes.status, 200);
      const priced = await priceRes.json();
      assert.equal(priced.ok, true);
      assert.equal(priced.unitMetrics.mode, 'exact');
      assert.ok(Array.isArray(priced.schedule) && priced.schedule.length > 0);
      assert.ok(Array.isArray(priced.elasticity?.demandCurve) && priced.elasticity.demandCurve.length === 7);

      // 4. Validation error handling on bad payload
      const badRes = await fetch(`${base}/api/v1/price`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId: '', instrumentId: firstInst.instrumentId, valuationDate: '2026-06-01' })
      });
      assert.equal(badRes.status, 400);

      // 5. Batch pricing isolation (one invalid, two valid)
      const batchRes = await fetch(`${base}/api/v1/price/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([
          { customerId: 'B1', instrumentId: firstInst.instrumentId, valuationDate: '2026-06-01', quantity: 10 },
          { customerId: 'B2', instrumentId: 'NONEXISTENT', valuationDate: '2026-06-01', quantity: 10 },
          { customerId: 'B3', instrumentId: firstInst.instrumentId, valuationDate: '2026-06-01', quantity: 25 }
        ])
      });
      assert.equal(batchRes.status, 200);
      const batchBody = await batchRes.json();
      assert.equal(batchBody.results[0].ok, true);
      assert.equal(batchBody.results[1].ok, false);
      assert.equal(batchBody.results[1].statusCode, 400);
      assert.equal(batchBody.results[2].ok, true);

      // 6. Sampling rate validation & update
      const badSamp = await fetch(`${base}/api/v1/verification/sampling`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ samplingRate: 2.5 })
      });
      assert.equal(badSamp.status, 400);

      const goodSamp = await fetch(`${base}/api/v1/verification/sampling`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ samplingRate: 0.5 })
      });
      assert.equal(goodSamp.status, 200);
      const sampBody = await goodSamp.json();
      assert.equal(sampBody.samplingRate, 0.5);

      // 7. Snapshot publish & metrics
      const snapList = await fetch(`${base}/api/v1/snapshots`).then((r) => r.json());
      const baseSnap = snapList.snapshots[0];
      const pubRes = await fetch(`${base}/api/v1/snapshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asOfDate: baseSnap.asOfDate,
          label: 'api_test_shock_+10bp',
          curves: {
            USD_GOVT: baseSnap.curves.USD_GOVT.map((p) => ({ tenorYears: p.tenorYears, zeroRate: p.zeroRate + 0.001 }))
          },
          indexRates: baseSnap.indexRates
        })
      });
      assert.equal(pubRes.status, 201);

      const metricsRes = await fetch(`${base}/api/v1/metrics`);
      assert.equal(metricsRes.status, 200);
      const metrics = await metricsRes.json();
      assert.ok(metrics.totalCompletedRequests >= 3);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await orchestrator.shutdown();
    }
  });
});
