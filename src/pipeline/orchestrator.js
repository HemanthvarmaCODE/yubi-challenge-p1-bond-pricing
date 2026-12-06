import os from 'node:os';
import { normalizeTermSheet } from '../engine/canonical.js';
import { SnapshotStore, createDefaultSnapshot, createMarketSnapshot } from '../engine/c5-snapshot.js';
import { AdmissionController } from './c1-admission.js';
import { DedupCanonicalizer } from './c2-dedup.js';
import { ConsistentHashRouter } from './c3-router.js';
import { PartitionedLfuResultStore } from './c7-result-store.js';
import { applyCustomerLayer } from './c8-elasticity.js';
import { VerificationPlane } from './c9-verification.js';
import { ShardPool } from '../workers/shard-pool.js';
import { PersistenceAdapter } from '../storage/persistence.js';

function computePercentile(sortedArr, p) {
  if (sortedArr.length === 0) return 0;
  const idx = Math.min(sortedArr.length - 1, Math.floor((p / 100) * sortedArr.length));
  return sortedArr[idx];
}

export class BondPricingOrchestrator {
  constructor(options = {}) {
    this.shardCount = options.shardCount ?? Math.min(4, Math.max(2, os.cpus().length));
    this.defaultSnapshot = createDefaultSnapshot();
    this.snapshotStore = new SnapshotStore([this.defaultSnapshot]);
    this.termSheetRegistry = new Map();

    this.persistence = options.persistence || new PersistenceAdapter();
    this.c1 = new AdmissionController(options.c1);
    this.c2 = new DedupCanonicalizer();
    this.c3 = new ConsistentHashRouter(this.shardCount, options.c3);
    this.shardPool = new ShardPool(this.shardCount, {
      c4MaxEntries: options.c4MaxEntries ?? 4096,
      initialSnapshots: [this.defaultSnapshot]
    });
    this.c7 = new PartitionedLfuResultStore(options.c7);
    this.c9 = new VerificationPlane(this.snapshotStore, {
      samplingRate: options.verificationSamplingRate ?? 0.1,
      persistence: this.persistence
    });

    this.latencySamplesMs = [];
    this.maxLatencySamples = 10000;
    this.totalCompletedRequests = 0;
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    await this.persistence.init();
    await this.shardPool.start();
    await this.persistence.saveSnapshot(this.defaultSnapshot);
    this.initialized = true;
  }

  registerTermSheet(rawTermSheet) {
    const normalized = normalizeTermSheet(rawTermSheet);
    this.termSheetRegistry.set(normalized.instrumentId, normalized);
    this.persistence.saveInstrument(normalized).catch(() => {});
    return normalized;
  }

  async publishSnapshot(rawSnapshot) {
    const snap = createMarketSnapshot(rawSnapshot);
    this.snapshotStore.put(snap);
    await this.shardPool.broadcastSnapshot(snap);
    this.persistence.saveSnapshot(snap).catch(() => {});
    return snap;
  }

  _recordLatencies(msValues) {
    for (const v of msValues) {
      this.latencySamplesMs.push(v);
    }
    if (this.latencySamplesMs.length > this.maxLatencySamples) {
      this.latencySamplesMs.splice(0, this.latencySamplesMs.length - this.maxLatencySamples);
    }
  }

  /**
   * Process a single request or a batch of requests end-to-end through C1 -> C9.
   */
  async processRequests(rawRequests) {
    if (!this.initialized) await this.init();
    const items = Array.isArray(rawRequests) ? rawRequests : [rawRequests];
    const startWallNs = process.hrtime.bigint();
    const defaultVersion = this.snapshotStore.latestVersion;

    const responses = new Array(items.length);
    const admittedIndices = [];

    // C1 Admission (per-request validation & bounded lane queuing)
    for (let i = 0; i < items.length; i++) {
      const admission = this.c1.enqueue(items[i], this.termSheetRegistry, defaultVersion);
      if (!admission.accepted) {
        responses[i] = {
          ok: false,
          statusCode: admission.statusCode,
          error: admission.error,
          customerId: items[i]?.customerId ?? null
        };
      } else {
        admittedIndices.push(i);
        admission.request._callerIndex = i;
      }
    }

    if (admittedIndices.length === 0) {
      return {
        results: responses,
        summary: {
          total: items.length,
          succeeded: 0,
          failed: items.length,
          wallTimeMs: Number(process.hrtime.bigint() - startWallNs) / 1e6
        }
      };
    }

    // Drain admitted requests from C1 dual-lane queues (interactive prioritized over bulk)
    const drained = this.c1.drainBatch(admittedIndices.length);

    // Map each drained request back to its caller promise & original index
    const waiterPromises = new Array(drained.length);
    const waiterResolvers = new Array(drained.length);
    for (let j = 0; j < drained.length; j++) {
      waiterPromises[j] = new Promise((resolve) => {
        waiterResolvers[j] = resolve;
      });
    }

    // C2 Dedup & Canonicalizer
    const { uniqueJobs } = this.c2.collapseBatch(drained, (idx) => waiterResolvers[idx]);

    // Check C7 Result Store before routing to shards
    const jobsToCompute = [];
    for (const job of uniqueJobs) {
      const cached = this.c7.get(job.pricingKey);
      if (cached) {
        this._fanOutC8(cached, job.waiters);
      } else {
        this.c2.registerInFlight(job);
        jobsToCompute.push(job);
      }
    }

    // C3 Partition Router -> group jobs by target shard
    const shardQueues = Array.from({ length: this.shardCount }, () => []);
    for (const job of jobsToCompute) {
      const { shardId } = this.c3.route(job.termSheetHash, job.waiters.length);
      shardQueues[shardId].push(job);
    }

    // Dispatch to shared-nothing Shard Workers in parallel
    const shardPromises = [];
    for (let s = 0; s < this.shardCount; s++) {
      if (shardQueues[s].length === 0) continue;
      const jobsForShard = shardQueues[s];
      const wireJobs = jobsForShard.map((j) => ({
        pricingKey: j.pricingKey,
        termSheetHash: j.termSheetHash,
        termSheet: j.termSheet,
        snapshotVersion: j.snapshotVersion,
        valuationDate: j.valuationDate,
        config: j.config
      }));

      shardPromises.push(
        this.shardPool.dispatchShardBatch(s, wireJobs).then((shardResults) => {
          for (let k = 0; k < shardResults.length; k++) {
            const resItem = shardResults[k];
            const originalJob = this.c2.completeInFlight(resItem.pricingKey) || jobsForShard[k];
            if (!resItem.ok) {
              for (const w of originalJob.waiters) {
                if (w.resolve) {
                  w.resolve({
                    ok: false,
                    statusCode: 400,
                    error: resItem.error,
                    customerId: w.req.customerId
                  });
                }
              }
              continue;
            }

            const sharedRecord = {
              ...resItem.result,
              pricingKey: resItem.pricingKey,
              shardId: resItem.shardId,
              c4CacheHit: resItem.c4CacheHit
            };

            // C7 Result Store
            this.c7.put(resItem.pricingKey, sharedRecord);

            // C9 Off-hot-path Verification sampling (for fast mode)
            if (sharedRecord.mode === 'fast') {
              this.c9.maybeEnqueue(originalJob, sharedRecord);
            }

            // C8 Per-Customer fan-out
            this._fanOutC8(sharedRecord, originalJob.waiters);
          }
        })
      );
    }

    await Promise.all(shardPromises);
    const resolvedWaiters = await Promise.all(waiterPromises);

    // Track per-request wall latency
    const totalWallMs = Number(process.hrtime.bigint() - startWallNs) / 1e6;
    const avgPerReqMs = drained.length > 0 ? totalWallMs / drained.length : totalWallMs;

    let succeeded = 0;
    let failed = items.length - admittedIndices.length;

    for (let j = 0; j < drained.length; j++) {
      const targetIdx = drained[j]._callerIndex;
      const res = resolvedWaiters[j];
      responses[targetIdx] = res;
      if (res.ok) succeeded++;
      else failed++;
    }

    this.totalCompletedRequests += succeeded;
    this._recordLatencies(new Array(Math.min(500, drained.length)).fill(avgPerReqMs));

    return {
      results: responses,
      summary: {
        total: items.length,
        succeeded,
        failed,
        uniqueJobsComputed: jobsToCompute.length,
        dedupedRequests: drained.length - jobsToCompute.length,
        wallTimeMs: Number(totalWallMs.toFixed(3)),
        throughputReqPerSec: totalWallMs > 0 ? Math.round((items.length / totalWallMs) * 1000) : 0
      }
    };
  }

  _fanOutC8(sharedRecord, waiters) {
    for (let i = 0; i < waiters.length; i++) {
      const w = waiters[i];
      try {
        const customerResult = applyCustomerLayer(sharedRecord, w.req, w.req.termSheet);
        if (w.resolve) {
          w.resolve({
            ok: true,
            statusCode: 200,
            ...customerResult
          });
        }
      } catch (err) {
        if (w.resolve) {
          w.resolve({
            ok: false,
            statusCode: 400,
            error: err.message,
            customerId: w.req.customerId
          });
        }
      }
    }
  }

  async getTelemetry() {
    const shardStats = await this.shardPool.getShardStats();
    const sortedLat = [...this.latencySamplesMs].sort((a, b) => a - b);

    return {
      totalCompletedRequests: this.totalCompletedRequests,
      latencyMs: {
        p50: Number(computePercentile(sortedLat, 50).toFixed(4)),
        p95: Number(computePercentile(sortedLat, 95).toFixed(4)),
        p99: Number(computePercentile(sortedLat, 99).toFixed(4)),
        sampleSize: sortedLat.length
      },
      c1Admission: this.c1.stats(),
      c2Dedup: this.c2.stats(),
      c3Router: this.c3.stats(),
      shards: shardStats,
      c5Snapshots: {
        latestVersion: this.snapshotStore.latestVersion,
        versionCount: this.snapshotStore.list().length
      },
      c7ResultStore: this.c7.stats(),
      c9Verification: this.c9.stats(),
      persistence: this.persistence.status()
    };
  }

  async shutdown() {
    await this.c9.drain();
    await this.shardPool.shutdown();
    await this.persistence.close();
  }
}
