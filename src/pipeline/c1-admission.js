import { parseISODate } from '../engine/day-count.js';
import { normalizeTermSheet } from '../engine/canonical.js';

/**
 * C1 Admission Controller:
 * - Per-request validation & normalization (isolated per-request errors)
 * - Dual-lane bounded queues (interactive vs bulk)
 * - Backpressure enforcement (HTTP 429) & fair anti-starvation scheduling
 */
export class AdmissionController {
  constructor(options = {}) {
    this.interactiveMaxQueue = options.interactiveMaxQueue ?? 2000;
    this.bulkMaxQueue = options.bulkMaxQueue ?? 25000;
    this.interactiveStreakLimit = options.interactiveStreakLimit ?? 16;

    this.interactiveQueue = [];
    this.interactiveHead = 0;
    this.bulkQueue = [];
    this.bulkHead = 0;
    this.interactiveStreak = 0;

    this.metrics = {
      acceptedInteractive: 0,
      acceptedBulk: 0,
      rejectedValidation: 0,
      rejectedBackpressure: 0,
      peakInteractiveQueue: 0,
      peakBulkQueue: 0
    };
  }

  validateRequest(raw, termSheetRegistry, defaultSnapshotVersion) {
    if (!raw || typeof raw !== 'object') {
      return { valid: false, statusCode: 400, error: 'Request item must be an object' };
    }

    const customerId = String(raw.customerId || '').trim();
    if (!customerId) {
      return { valid: false, statusCode: 400, error: 'Missing required customerId' };
    }

    let valuationDate;
    try {
      valuationDate = parseISODate(raw.valuationDate || '2026-06-01').iso;
    } catch (err) {
      return { valid: false, statusCode: 400, error: `Invalid valuationDate: ${err.message}` };
    }

    let settlementDate = valuationDate;
    if (raw.settlementDate) {
      try {
        settlementDate = parseISODate(raw.settlementDate).iso;
      } catch (err) {
        return { valid: false, statusCode: 400, error: `Invalid settlementDate: ${err.message}` };
      }
    }

    let termSheet;
    try {
      if (raw.termSheet && typeof raw.termSheet === 'object') {
        termSheet = normalizeTermSheet(raw.termSheet);
      } else if (raw.instrumentId && termSheetRegistry?.has(raw.instrumentId)) {
        termSheet = termSheetRegistry.get(raw.instrumentId);
      } else {
        return {
          valid: false,
          statusCode: 400,
          error: `Missing termSheet or unknown instrumentId "${raw.instrumentId || ''}"`
        };
      }
    } catch (err) {
      return { valid: false, statusCode: 400, error: `Invalid termSheet: ${err.message}` };
    }

    const quantity = raw.quantity !== undefined ? Number(raw.quantity) : 1;
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return { valid: false, statusCode: 400, error: `Invalid customer quantity: ${raw.quantity}` };
    }

    const lane = raw.lane === 'bulk' ? 'bulk' : 'interactive';
    const config = {
      mode: raw.config?.mode === 'exact' ? 'exact' : 'fast',
      yieldOverride: raw.config?.yieldOverride !== undefined && raw.config?.yieldOverride !== null
        ? Number(raw.config.yieldOverride)
        : null,
      spreadBps: raw.config?.spreadBps !== undefined ? Number(raw.config.spreadBps) : termSheet.spreadBps,
      compounding: raw.config?.compounding ? String(raw.config.compounding).toUpperCase() : termSheet.compounding,
      interpolation: raw.config?.interpolation || 'LOG_LINEAR_DF'
    };

    if (config.yieldOverride !== null && (!Number.isFinite(config.yieldOverride) || config.yieldOverride <= -0.95 || config.yieldOverride > 10)) {
      return { valid: false, statusCode: 400, error: `Invalid yieldOverride: ${raw.config.yieldOverride}` };
    }

    const demandParams = raw.demandParams && typeof raw.demandParams === 'object'
      ? {
          model: String(raw.demandParams.model || 'isoelastic').toLowerCase(),
          baseQuantity: Number(raw.demandParams.baseQuantity ?? quantity),
          referencePrice: Number(raw.demandParams.referencePrice ?? 100),
          referenceYield: Number(raw.demandParams.referenceYield ?? 0.05),
          priceElasticity: Number(raw.demandParams.priceElasticity ?? -1.5),
          maxQuantity: Number(raw.demandParams.maxQuantity ?? quantity * 2),
          steepness: Number(raw.demandParams.steepness ?? 12),
          includeCurve: Boolean(raw.demandParams.includeCurve)
        }
      : null;

    return {
      valid: true,
      request: {
        requestId: raw.requestId || null,
        customerId,
        lane,
        termSheet,
        valuationDate,
        settlementDate,
        snapshotVersion: raw.snapshotVersion || defaultSnapshotVersion,
        quantity,
        demandParams,
        config
      }
    };
  }

  enqueue(raw, termSheetRegistry, defaultSnapshotVersion) {
    const validated = this.validateRequest(raw, termSheetRegistry, defaultSnapshotVersion);
    if (!validated.valid) {
      this.metrics.rejectedValidation++;
      return { accepted: false, statusCode: validated.statusCode, error: validated.error };
    }

    const req = validated.request;
    if (req.lane === 'interactive') {
      const iLen = this.interactiveQueue.length - this.interactiveHead;
      if (iLen >= this.interactiveMaxQueue) {
        this.metrics.rejectedBackpressure++;
        return {
          accepted: false,
          statusCode: 429,
          error: `Interactive lane backpressure: queue limit (${this.interactiveMaxQueue}) reached`
        };
      }
      this.interactiveQueue.push(req);
      this.metrics.acceptedInteractive++;
      if (iLen + 1 > this.metrics.peakInteractiveQueue) {
        this.metrics.peakInteractiveQueue = iLen + 1;
      }
    } else {
      const bLen = this.bulkQueue.length - this.bulkHead;
      if (bLen >= this.bulkMaxQueue) {
        this.metrics.rejectedBackpressure++;
        return {
          accepted: false,
          statusCode: 429,
          error: `Bulk lane backpressure: queue limit (${this.bulkMaxQueue}) reached`
        };
      }
      this.bulkQueue.push(req);
      this.metrics.acceptedBulk++;
      if (bLen + 1 > this.metrics.peakBulkQueue) {
        this.metrics.peakBulkQueue = bLen + 1;
      }
    }

    return { accepted: true, request: req };
  }

  /**
   * Drain up to `maxBatch` requests giving interactive lane priority with anti-starvation (O(1) per pop).
   */
  drainBatch(maxBatch = 2000) {
    const out = [];
    while (
      out.length < maxBatch &&
      (this.interactiveHead < this.interactiveQueue.length || this.bulkHead < this.bulkQueue.length)
    ) {
      const hasInteractive = this.interactiveHead < this.interactiveQueue.length;
      const hasBulk = this.bulkHead < this.bulkQueue.length;
      if (hasInteractive && (!hasBulk || this.interactiveStreak < this.interactiveStreakLimit)) {
        out.push(this.interactiveQueue[this.interactiveHead++]);
        this.interactiveStreak++;
      } else if (hasBulk) {
        out.push(this.bulkQueue[this.bulkHead++]);
        this.interactiveStreak = 0;
      }
    }
    if (this.interactiveHead >= this.interactiveQueue.length) {
      this.interactiveQueue.length = 0;
      this.interactiveHead = 0;
    } else if (this.interactiveHead > 1024) {
      this.interactiveQueue = this.interactiveQueue.slice(this.interactiveHead);
      this.interactiveHead = 0;
    }
    if (this.bulkHead >= this.bulkQueue.length) {
      this.bulkQueue.length = 0;
      this.bulkHead = 0;
    } else if (this.bulkHead > 1024) {
      this.bulkQueue = this.bulkQueue.slice(this.bulkHead);
      this.bulkHead = 0;
    }
    return out;
  }

  queueDepths() {
    return {
      interactive: this.interactiveQueue.length - this.interactiveHead,
      bulk: this.bulkQueue.length - this.bulkHead
    };
  }

  stats() {
    return {
      ...this.metrics,
      currentInteractiveQueue: this.interactiveQueue.length - this.interactiveHead,
      currentBulkQueue: this.bulkQueue.length - this.bulkHead,
      interactiveMaxQueue: this.interactiveMaxQueue,
      bulkMaxQueue: this.bulkMaxQueue
    };
  }
}
