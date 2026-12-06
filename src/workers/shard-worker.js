import { parentPort, workerData } from 'node:worker_threads';
import { StaticScheduleCache } from '../engine/c4-static-schedule.js';
import { SnapshotStore, createDefaultSnapshot } from '../engine/c5-snapshot.js';
import { priceBond } from '../engine/c6-pricing-core.js';

const shardId = workerData?.shardId ?? 0;
const scheduleCache = new StaticScheduleCache(workerData?.c4MaxEntries ?? 4096);
const snapshotStore = new SnapshotStore([createDefaultSnapshot()]);

if (Array.isArray(workerData?.initialSnapshots)) {
  for (const snap of workerData.initialSnapshots) {
    snapshotStore.put(snap);
  }
}

let jobsProcessed = 0;
let totalComputeNs = 0n;

function executeSingleJob(job) {
  const t0 = process.hrtime.bigint();
  const snapshot = snapshotStore.get(job.snapshotVersion);
  if (!snapshot) {
    return {
      pricingKey: job.pricingKey,
      ok: false,
      error: `Snapshot version "${job.snapshotVersion}" not found on shard ${shardId}`
    };
  }
  const { schedule, cacheHit } = scheduleCache.getOrBuild(job.termSheet, job.termSheetHash);
  const priced = priceBond(schedule, snapshot, job.valuationDate, job.config);
  const elapsedNs = process.hrtime.bigint() - t0;
  jobsProcessed++;
  totalComputeNs += elapsedNs;

  return {
    pricingKey: job.pricingKey,
    ok: true,
    shardId,
    c4CacheHit: cacheHit,
    computeMicros: Number(elapsedNs) / 1000,
    result: priced
  };
}

parentPort.on('message', (msg) => {
  if (msg.type === 'PUT_SNAPSHOT') {
    snapshotStore.put(msg.snapshot);
    parentPort.postMessage({ type: 'ACK_SNAPSHOT', requestId: msg.requestId, shardId });
    return;
  }

  if (msg.type === 'PRICE_BATCH') {
    const results = new Array(msg.jobs.length);
    for (let i = 0; i < msg.jobs.length; i++) {
      results[i] = executeSingleJob(msg.jobs[i]);
    }
    parentPort.postMessage({
      type: 'BATCH_RESULT',
      batchId: msg.batchId,
      shardId,
      results
    });
    return;
  }

  if (msg.type === 'STATS') {
    parentPort.postMessage({
      type: 'STATS_RESULT',
      requestId: msg.requestId,
      shardId,
      stats: {
        shardId,
        jobsProcessed,
        avgComputeMicros: jobsProcessed > 0 ? Number(totalComputeNs) / 1000 / jobsProcessed : 0,
        c4Cache: scheduleCache.stats(),
        snapshotCount: snapshotStore.list().length
      }
    });
  }
});
