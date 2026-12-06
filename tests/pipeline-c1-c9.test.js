import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BondPricingOrchestrator } from '../src/pipeline/orchestrator.js';
import { ConsistentHashRouter } from '../src/pipeline/c3-router.js';
import { PartitionedLfuResultStore } from '../src/pipeline/c7-result-store.js';
import { getSampleCatalog, generateBurstWorkload } from '../src/data/sample-workload.js';

describe('C1-C9 Pipeline Architecture & System Invariants', () => {
  it('C1 isolates per-request validation errors and enforces bounded queue backpressure (429)', async () => {
    const orch = new BondPricingOrchestrator({
      shardCount: 2,
      c1: { interactiveMaxQueue: 3, bulkMaxQueue: 2 },
      verificationSamplingRate: 0
    });
    await orch.init();
    const ts = getSampleCatalog()[0];

    try {
      // Mix valid & invalid requests in one batch
      const out = await orch.processRequests([
        { customerId: 'C1', lane: 'interactive', termSheet: ts, valuationDate: '2026-06-01', quantity: 10 },
        { customerId: '', lane: 'interactive', termSheet: ts, valuationDate: '2026-06-01', quantity: 10 }, // invalid customerId
        { customerId: 'C2', lane: 'bulk', termSheet: ts, valuationDate: 'bad-date', quantity: 10 }, // invalid date
        { customerId: 'C3', lane: 'bulk', termSheet: ts, valuationDate: '2026-06-01', quantity: 20 }
      ]);
      assert.equal(out.results[0].ok, true);
      assert.equal(out.results[1].ok, false);
      assert.equal(out.results[1].statusCode, 400);
      assert.equal(out.results[2].ok, false);
      assert.equal(out.results[2].statusCode, 400);
      assert.equal(out.results[3].ok, true);

      // Direct C1 backpressure test: bulkMaxQueue is 2 -> 3rd queued item gets 429
      const a1 = orch.c1.enqueue({ customerId: 'B1', lane: 'bulk', termSheet: ts, valuationDate: '2026-06-01' }, null, 'v1');
      const a2 = orch.c1.enqueue({ customerId: 'B2', lane: 'bulk', termSheet: ts, valuationDate: '2026-06-01' }, null, 'v1');
      const a3 = orch.c1.enqueue({ customerId: 'B3', lane: 'bulk', termSheet: ts, valuationDate: '2026-06-01' }, null, 'v1');
      assert.equal(a1.accepted, true);
      assert.equal(a2.accepted, true);
      assert.equal(a3.accepted, false);
      assert.equal(a3.statusCode, 429);
    } finally {
      await orch.shutdown();
    }
  });

  it('C2 collapses 1,000 duplicate requests into 1 shard computation while computing distinct C8 customer elasticity', async () => {
    const orch = new BondPricingOrchestrator({ shardCount: 2, verificationSamplingRate: 0 });
    await orch.init();
    const ts = getSampleCatalog()[0];

    try {
      const batch = Array.from({ length: 1000 }, (_, i) => ({
        requestId: `dup-${i}`,
        customerId: `CUST-${i}`,
        lane: i % 5 === 0 ? 'interactive' : 'bulk',
        termSheet: ts,
        valuationDate: '2026-06-01',
        settlementDate: i % 2 === 0 ? '2026-06-01' : '2026-06-03',
        quantity: 10 + i,
        demandParams: {
          model: i % 3 === 0 ? 'isoelastic' : i % 3 === 1 ? 'linear' : 'logistic',
          baseQuantity: 10 + i,
          referencePrice: 100,
          priceElasticity: -1.5,
          maxQuantity: (10 + i) * 2
        }
      }));

      const res = await orch.processRequests(batch);
      assert.equal(res.summary.succeeded, 1000);
      assert.equal(res.summary.uniqueJobsComputed, 1);
      assert.equal(res.summary.dedupedRequests, 999);

      // Verify C1 reordering preserved caller response indices & C8 customer-specific fields
      assert.equal(res.results[0].customerId, 'CUST-0');
      assert.equal(res.results[999].customerId, 'CUST-999');
      assert.notEqual(res.results[0].position.marketValueDirty, res.results[1].position.marketValueDirty);
      assert.ok(res.results[0].elasticity.projectedDemandQuantity > 0);
    } finally {
      await orch.shutdown();
    }
  });

  it('C3 consistent hashing moves minimal keys on shard expansion and replicates hot instruments', () => {
    const router = new ConsistentHashRouter(4, { hotThreshold: 5, hotReplicaCount: 3 });
    const keys = Array.from({ length: 200 }, (_, i) => `inst_hash_${i}`);
    const moveFraction = router.simulateScaleMoveFraction(keys, 5);
    // Ideal 4 -> 5 move fraction is ~20%; ensure well below 35%
    assert.ok(moveFraction < 0.35, `Expected minimal consistent hash movement, got ${moveFraction}`);

    const routedShards = new Set();
    for (let i = 0; i < 20; i++) {
      const { shardId } = router.route('hot-instrument-hash', 1);
      routedShards.add(shardId);
    }
    assert.ok(routedShards.size >= 2, 'Hot instrument must spread across multiple replica shards');
  });

  it('C5 pins requests deterministically to immutable snapshot versions even after newer snapshots publish', async () => {
    const orch = new BondPricingOrchestrator({ shardCount: 2, verificationSamplingRate: 0 });
    await orch.init();
    const ts = getSampleCatalog()[0];
    const v1 = orch.snapshotStore.latestVersion;

    try {
      const r1 = await orch.processRequests([{
        customerId: 'PIN-1',
        termSheet: ts,
        valuationDate: '2026-06-01',
        snapshotVersion: v1
      }]);

      // Publish shocked snapshot (+100 bps)
      const baseSnap = orch.snapshotStore.get(v1);
      const shockedCurves = {};
      for (const [k, pts] of Object.entries(baseSnap.curves)) {
        shockedCurves[k] = pts.map((p) => ({ tenorYears: p.tenorYears, zeroRate: p.zeroRate + 0.01 }));
      }
      const v2Snap = await orch.publishSnapshot({
        asOfDate: baseSnap.asOfDate,
        label: 'shock_+100bp',
        curves: shockedCurves,
        indexRates: baseSnap.indexRates
      });

      const r2Latest = await orch.processRequests([{
        customerId: 'PIN-2',
        termSheet: ts,
        valuationDate: '2026-06-01',
        snapshotVersion: v2Snap.snapshotVersion
      }]);
      const r1Replay = await orch.processRequests([{
        customerId: 'PIN-3',
        termSheet: ts,
        valuationDate: '2026-06-01',
        snapshotVersion: v1
      }]);

      assert.ok(r2Latest.results[0].unitMetrics.dirtyPrice < r1.results[0].unitMetrics.dirtyPrice);
      assert.equal(r1Replay.results[0].unitMetrics.dirtyPrice, r1.results[0].unitMetrics.dirtyPrice);
    } finally {
      await orch.shutdown();
    }
  });

  it('C7 LFU Result Store evicts cold keys while retaining frequent keys', () => {
    const store = new PartitionedLfuResultStore({ partitions: 1, maxEntries: 2 });
    store.put('aaaaaa_hot', { p: 1 });
    store.get('aaaaaa_hot');
    store.get('aaaaaa_hot'); // freq = 3
    store.put('bbbbbb_cold1', { p: 2 }); // freq = 1
    store.put('cccccc_new', { p: 3 }); // triggers eviction of cold1 (freq 1)

    assert.notEqual(store.get('aaaaaa_hot'), null);
    assert.equal(store.get('bbbbbb_cold1'), null);
    assert.notEqual(store.get('cccccc_new'), null);
  });

  it('C9 Verification Plane audits sampled fast jobs against Exact Mode and catches corrupted results', async () => {
    const orch = new BondPricingOrchestrator({ shardCount: 2, verificationSamplingRate: 1.0 });
    await orch.init();
    const catalog = getSampleCatalog();

    try {
      const burst = generateBurstWorkload(200, catalog, 99);
      await orch.processRequests(burst);
      await orch.c9.drain();

      const stats = orch.c9.stats();
      assert.ok(stats.sampledCount > 0);
      assert.equal(stats.failedCount, 0);

      // Inject deliberate corrupted fast result to prove C9 alert detection
      orch.c9.maybeEnqueue(
        {
          pricingKey: 'corrupt_key_test',
          termSheet: catalog[0],
          snapshotVersion: orch.snapshotStore.latestVersion,
          valuationDate: '2026-06-01',
          config: { mode: 'fast', spreadBps: catalog[0].spreadBps }
        },
        {
          matured: false,
          dirtyPrice: 999.99,
          cleanPrice: 999.0,
          accruedInterest: 0.99,
          ytm: 0.05,
          modifiedDuration: 4,
          convexity: 20
        },
        true
      );
      await orch.c9.drain();
      const after = orch.c9.stats();
      assert.equal(after.failedCount, 1);
      assert.equal(after.alerts.length, 1);
      assert.equal(after.alerts[0].invariants.dirtyParityOk, false);
    } finally {
      await orch.shutdown();
    }
  });
});
