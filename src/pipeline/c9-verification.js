import { buildStaticSchedule } from '../engine/c4-static-schedule.js';
import { priceBond } from '../engine/c6-pricing-core.js';

/**
 * C9 Verification Plane:
 * - Operates strictly OFF the hot path
 * - Samples completed results according to `samplingRate`
 * - Replays via C6 Exact Mode (BigInt 10^18 fixed-point decimal)
 * - Verifies numerical parity & financial math invariants, raising structured alerts on breach
 */
export class VerificationPlane {
  constructor(snapshotStore, options = {}) {
    this.snapshotStore = snapshotStore;
    this.samplingRate = options.samplingRate ?? 0.1;
    this.parityTolerance = options.parityTolerance ?? 1e-8;
    this.identityTolerance = options.identityTolerance ?? 1e-11;
    this.persistence = options.persistence || null;
    this.maxHistory = options.maxHistory ?? 200;

    this.queue = [];
    this.processing = false;
    this.drainWaiters = [];

    this.metrics = {
      sampledCount: 0,
      passedCount: 0,
      failedCount: 0,
      maxDirtyParityError: 0,
      maxYtmParityError: 0,
      lastCheckedAt: null
    };
    this.recentReports = [];
    this.alerts = [];
  }

  setSamplingRate(rate) {
    this.samplingRate = Math.max(0, Math.min(1, Number(rate)));
  }

  /**
   * Deterministic or probabilistic sampling hook called off the hot path after C7 store.
   */
  maybeEnqueue(job, fastResult, forceSample = false) {
    if (!forceSample && this.samplingRate <= 0) return false;
    if (!forceSample && this.samplingRate < 1) {
      // Deterministic hash-based sampling mixed with counter for reproducible coverage
      const hashByte = parseInt(job.pricingKey.slice(0, 4), 16) / 65535;
      if (hashByte > this.samplingRate) return false;
    }

    this.queue.push({ job, fastResult });
    if (!this.processing) {
      this._scheduleNext();
    }
    return true;
  }

  _scheduleNext() {
    this.processing = true;
    setImmediate(() => this._processQueueSlice());
  }

  _processQueueSlice() {
    const sliceLimit = 25;
    let count = 0;
    while (this.queue.length > 0 && count < sliceLimit) {
      const item = this.queue.shift();
      this._verifyOne(item.job, item.fastResult);
      count++;
    }

    if (this.queue.length > 0) {
      setImmediate(() => this._processQueueSlice());
    } else {
      this.processing = false;
      const waiters = this.drainWaiters.splice(0, this.drainWaiters.length);
      for (const resolve of waiters) resolve();
    }
  }

  _verifyOne(job, fastResult) {
    const snapshot = this.snapshotStore.get(job.snapshotVersion);
    if (!snapshot) return;

    const schedule = buildStaticSchedule(job.termSheet);
    const exactResult = priceBond(schedule, snapshot, job.valuationDate, {
      ...job.config,
      mode: 'exact'
    });

    const dirtyError = Math.abs(fastResult.dirtyPrice - exactResult.dirtyPrice);
    const cleanError = Math.abs(fastResult.cleanPrice - exactResult.cleanPrice);
    const ytmError = Math.abs(fastResult.ytm - exactResult.ytm);
    const identityError = Math.abs((fastResult.cleanPrice + fastResult.accruedInterest) - fastResult.dirtyPrice);

    const invariants = {
      dirtyParityOk: dirtyError <= this.parityTolerance,
      cleanParityOk: cleanError <= this.parityTolerance,
      ytmParityOk: ytmError <= this.parityTolerance,
      accountingIdentityOk: identityError <= this.identityTolerance,
      nonNegativeDurationOk: fastResult.matured || fastResult.modifiedDuration >= -1e-12,
      nonNegativeConvexityOk: fastResult.matured || fastResult.convexity >= -1e-12
    };

    const passed = Object.values(invariants).every(Boolean);

    this.metrics.sampledCount++;
    if (passed) this.metrics.passedCount++;
    else this.metrics.failedCount++;

    if (dirtyError > this.metrics.maxDirtyParityError) this.metrics.maxDirtyParityError = dirtyError;
    if (ytmError > this.metrics.maxYtmParityError) this.metrics.maxYtmParityError = ytmError;
    this.metrics.lastCheckedAt = new Date().toISOString();

    const report = {
      timestamp: this.metrics.lastCheckedAt,
      pricingKey: job.pricingKey,
      instrumentId: job.termSheet.instrumentId,
      snapshotVersion: job.snapshotVersion,
      valuationDate: job.valuationDate,
      passed,
      dirtyError,
      cleanError,
      ytmError,
      identityError,
      invariants,
      fastDirty: fastResult.dirtyPrice,
      exactDirty: exactResult.dirtyPrice,
      exactDirtyString: exactResult.exactStrings?.dirtyPrice || null
    };

    this.recentReports.unshift(report);
    if (this.recentReports.length > this.maxHistory) {
      this.recentReports.pop();
    }

    if (!passed) {
      this.alerts.unshift(report);
      if (this.alerts.length > 100) this.alerts.pop();
    }

    if (this.persistence) {
      this.persistence.saveVerificationReport(report).catch(() => {});
    }
  }

  /**
   * Wait for all queued off-hot-path verifications to finish (for deterministic tests/CLI).
   */
  drain() {
    if (!this.processing && this.queue.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.drainWaiters.push(resolve);
    });
  }

  stats() {
    return {
      ...this.metrics,
      samplingRate: this.samplingRate,
      pendingQueue: this.queue.length,
      alertCount: this.alerts.length,
      recentReports: this.recentReports.slice(0, 20),
      alerts: this.alerts.slice(0, 20)
    };
  }
}
