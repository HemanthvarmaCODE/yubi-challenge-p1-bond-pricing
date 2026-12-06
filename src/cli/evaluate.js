import os from 'node:os';
import { BondPricingOrchestrator } from '../pipeline/orchestrator.js';
import { getSampleCatalog, generateDynamicInstruments, generateBurstWorkload } from '../data/sample-workload.js';

function parseArgs(argv) {
  const opts = {
    requests: 10000,
    shards: Math.min(4, Math.max(2, os.cpus().length)),
    verificationRate: 0.25,
    instruments: 120
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--requests' && argv[i + 1]) opts.requests = Number(argv[++i]);
    else if (argv[i] === '--shards' && argv[i + 1]) opts.shards = Number(argv[++i]);
    else if (argv[i] === '--verification-rate' && argv[i + 1]) opts.verificationRate = Number(argv[++i]);
    else if (argv[i] === '--instruments' && argv[i + 1]) opts.instruments = Number(argv[++i]);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log('======================================================================');
  console.log(' YUBI HIGH-PRECISION BOND PRICING ENGINE — END-TO-END EVALUATION');
  console.log('======================================================================');
  console.log(`Config: requests=${opts.requests}, shards=${opts.shards}, instruments=${opts.instruments}, C9_sampling=${opts.verificationRate * 100}%`);

  const orchestrator = new BondPricingOrchestrator({
    shardCount: opts.shards,
    verificationSamplingRate: opts.verificationRate,
    c1: {
      interactiveMaxQueue: Math.max(5000, opts.requests),
      bulkMaxQueue: Math.max(30000, opts.requests + 5000)
    }
  });
  await orchestrator.init();

  const catalog = getSampleCatalog();
  const dynamicUniverse = generateDynamicInstruments(opts.instruments, 2026);
  for (const inst of dynamicUniverse) {
    orchestrator.registerTermSheet(inst);
  }

  // Phase 1: Catalog Exact vs Fast Parity Check
  console.log('\n[Phase 1] Sample Catalog Fast vs Exact Mode Parity Check...');
  const fastReqs = catalog.map((ts, idx) => ({
    requestId: `cat-fast-${idx}`,
    customerId: 'AUDIT-FAST',
    lane: 'interactive',
    termSheet: ts,
    valuationDate: '2026-06-01',
    settlementDate: '2026-06-02',
    quantity: 100,
    demandParams: {
      model: 'isoelastic',
      baseQuantity: 100,
      referencePrice: 100,
      priceElasticity: -1.5,
      includeCurve: false
    },
    config: { mode: 'fast', spreadBps: ts.spreadBps }
  }));
  const exactReqs = catalog.map((ts, idx) => ({
    ...fastReqs[idx],
    requestId: `cat-exact-${idx}`,
    customerId: 'AUDIT-EXACT',
    config: { mode: 'exact', spreadBps: ts.spreadBps }
  }));

  const fastOut = await orchestrator.processRequests(fastReqs);
  const exactOut = await orchestrator.processRequests(exactReqs);

  let maxCatalogParityDiff = 0;
  for (let i = 0; i < catalog.length; i++) {
    const f = fastOut.results[i];
    const e = exactOut.results[i];
    if (!f.ok || !e.ok) {
      throw new Error(`Catalog pricing failed for ${catalog[i].instrumentId}: ${f.error || e.error}`);
    }
    const diff = Math.abs(f.unitMetrics.dirtyPrice - e.unitMetrics.dirtyPrice);
    if (diff > maxCatalogParityDiff) maxCatalogParityDiff = diff;
    console.log(
      `  ${catalog[i].instrumentId.padEnd(20)} | Dirty=${f.unitMetrics.dirtyPrice.toFixed(6)} | Clean=${f.unitMetrics.cleanPrice.toFixed(6)} | YTM=${(f.unitMetrics.ytm * 100).toFixed(3)}% | DV01=${f.unitMetrics.dv01.toFixed(5)} | |Fast-Exact|=${diff.toExponential(2)}`
    );
  }
  if (maxCatalogParityDiff > 1e-8) {
    throw new Error(`Fast vs Exact parity violation: ${maxCatalogParityDiff}`);
  }

  // Phase 2: 10,000-Request Burst Workload (C1 -> C9)
  console.log(`\n[Phase 2] Executing ${opts.requests.toLocaleString()}-Request Burst (10% Interactive / 90% Bulk, Hot-Key Skew)...`);
  const burst = generateBurstWorkload(opts.requests, dynamicUniverse, 2026);
  const burstRes = await orchestrator.processRequests(burst);
  console.log(`  Succeeded       : ${burstRes.summary.succeeded} / ${burstRes.summary.total}`);
  console.log(`  Wall Time       : ${burstRes.summary.wallTimeMs.toFixed(2)} ms`);
  console.log(`  Throughput      : ${burstRes.summary.throughputReqPerSec.toLocaleString()} req/s`);
  console.log(`  Unique Jobs     : ${burstRes.summary.uniqueJobsComputed} (Deduped: ${burstRes.summary.dedupedRequests})`);

  // Phase 3: Warm C7 LFU Result Store Retry Burst (2,000 requests)
  console.log('\n[Phase 3] Executing 2,000-Request Retry/Repeat Burst (C7 LFU Result Store)...');
  const retryBurst = burst.slice(0, 2000).map((r, i) => ({ ...r, requestId: `retry-${i}` }));
  const retryRes = await orchestrator.processRequests(retryBurst);
  console.log(`  Succeeded       : ${retryRes.summary.succeeded} / ${retryRes.summary.total}`);
  console.log(`  Wall Time       : ${retryRes.summary.wallTimeMs.toFixed(2)} ms`);
  console.log(`  Throughput      : ${retryRes.summary.throughputReqPerSec.toLocaleString()} req/s`);
  console.log(`  C7 Cache Served : ${retryRes.summary.dedupedRequests} / ${retryRes.summary.total}`);

  // Phase 4: Drain C9 Off-Hot-Path Verification Plane
  console.log('\n[Phase 4] Draining C9 Verification Plane...');
  await orchestrator.c9.drain();
  const telemetry = await orchestrator.getTelemetry();

  console.log('\n--- C1-C9 Telemetry Summary ---');
  console.log(JSON.stringify({
    latencyMs: telemetry.latencyMs,
    c1Admission: telemetry.c1Admission,
    c2Dedup: telemetry.c2Dedup,
    c3Router: {
      shardCount: telemetry.c3Router.shardCount,
      hotInstrumentsDetected: telemetry.c3Router.hotInstrumentsDetected,
      hotRoutedJobs: telemetry.c3Router.hotRoutedJobs,
      shardLoads: telemetry.c3Router.shardLoads
    },
    c7ResultStore: telemetry.c7ResultStore,
    c9Verification: {
      sampledCount: telemetry.c9Verification.sampledCount,
      passedCount: telemetry.c9Verification.passedCount,
      failedCount: telemetry.c9Verification.failedCount,
      maxDirtyParityError: telemetry.c9Verification.maxDirtyParityError,
      maxYtmParityError: telemetry.c9Verification.maxYtmParityError
    },
    persistence: telemetry.persistence
  }, null, 2));

  if (telemetry.c9Verification.failedCount > 0) {
    throw new Error(`C9 Verification detected ${telemetry.c9Verification.failedCount} invariant failures!`);
  }

  await orchestrator.shutdown();
  console.log('\n[PASS] Evaluation completed with zero invariant violations.');
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
