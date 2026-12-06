import { computeTermSheetHash, computeCanonicalPricingKey } from '../engine/canonical.js';

/**
 * C2 Dedup & Canonicalizer:
 * - Computes canonical pricingKey = hash(termSheet, snapshotVersion, valuationDate, config)
 * - Collapses burst batches (e.g. 10K requests -> distinct pricings)
 * - Coalesces in-flight duplicate requests (Singleflight pattern)
 */
export class DedupCanonicalizer {
  constructor() {
    this.inFlight = new Map(); // pricingKey -> { job, waiters: [] }
    this.metrics = {
      totalRequests: 0,
      uniqueJobsCreated: 0,
      batchDeduplicated: 0,
      inFlightCoalesced: 0
    };
  }

  /**
   * Build canonical key & termSheetHash for a validated C1 request.
   */
  canonicalize(req) {
    const termSheetHash = computeTermSheetHash(req.termSheet);
    const pricingKey = computeCanonicalPricingKey({
      termSheetHash,
      snapshotVersion: req.snapshotVersion,
      valuationDate: req.valuationDate,
      config: req.config
    });
    return { termSheetHash, pricingKey };
  }

  /**
   * Collapse an array of validated requests into unique jobs + customer waiters.
   * Returns { uniqueJobs: Array<{ pricingKey, termSheetHash, termSheet, snapshotVersion, valuationDate, config, waiters }>, coalescedToInFlight: number }
   */
  collapseBatch(requests, resolveCallback) {
    const batchMap = new Map();
    const uniqueJobs = [];
    let coalescedToInFlight = 0;

    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];
      this.metrics.totalRequests++;
      const { termSheetHash, pricingKey } = this.canonicalize(req);
      const waiter = { req, index: i, resolve: resolveCallback ? resolveCallback(i) : null };

      // 1. Check already in-flight singleflight jobs
      if (this.inFlight.has(pricingKey)) {
        this.inFlight.get(pricingKey).waiters.push(waiter);
        this.metrics.inFlightCoalesced++;
        coalescedToInFlight++;
        continue;
      }

      // 2. Check current batch map
      if (batchMap.has(pricingKey)) {
        batchMap.get(pricingKey).waiters.push(waiter);
        this.metrics.batchDeduplicated++;
        continue;
      }

      const job = {
        pricingKey,
        termSheetHash,
        termSheet: req.termSheet,
        snapshotVersion: req.snapshotVersion,
        valuationDate: req.valuationDate,
        config: req.config,
        lane: req.lane,
        waiters: [waiter]
      };
      batchMap.set(pricingKey, job);
      uniqueJobs.push(job);
      this.metrics.uniqueJobsCreated++;
    }

    return { uniqueJobs, coalescedToInFlight };
  }

  registerInFlight(job) {
    this.inFlight.set(job.pricingKey, job);
  }

  completeInFlight(pricingKey) {
    const job = this.inFlight.get(pricingKey);
    this.inFlight.delete(pricingKey);
    return job;
  }

  stats() {
    const collapseRatio = this.metrics.totalRequests > 0
      ? 1 - this.metrics.uniqueJobsCreated / this.metrics.totalRequests
      : 0;
    return {
      ...this.metrics,
      inFlightCount: this.inFlight.size,
      dedupCollapseRatio: Number(collapseRatio.toFixed(4))
    };
  }
}
