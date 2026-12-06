import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_FILE = path.join(__dirname, 'shard-worker.js');

/**
 * Pool of N shared-nothing Shard Workers (node:worker_threads).
 * Each shard maintains its own C4 StaticScheduleCache, C5 read-only SnapshotStore, and C6 Pricing Core.
 */
export class ShardPool {
  constructor(shardCount = Math.min(4, Math.max(2, os.cpus().length)), options = {}) {
    this.shardCount = Math.max(1, shardCount);
    this.c4MaxEntries = options.c4MaxEntries ?? 4096;
    this.initialSnapshots = options.initialSnapshots || [];
    this.workers = [];
    this.pendingBatches = new Map();
    this.pendingControl = new Map();
    this.seq = 0;
    this.started = false;
  }

  async start() {
    if (this.started) return;
    const readyPromises = [];
    for (let s = 0; s < this.shardCount; s++) {
      const worker = new Worker(WORKER_FILE, {
        workerData: {
          shardId: s,
          c4MaxEntries: this.c4MaxEntries,
          initialSnapshots: this.initialSnapshots
        }
      });

      worker.on('message', (msg) => {
        if (msg.type === 'BATCH_RESULT') {
          const entry = this.pendingBatches.get(msg.batchId);
          if (entry) {
            this.pendingBatches.delete(msg.batchId);
            entry.resolve(msg.results);
          }
        } else if (msg.type === 'ACK_SNAPSHOT' || msg.type === 'STATS_RESULT') {
          const entry = this.pendingControl.get(msg.requestId);
          if (entry) {
            this.pendingControl.delete(msg.requestId);
            entry.resolve(msg);
          }
        }
      });

      worker.on('error', (err) => {
        // Reject any pending batches assigned to this shard
        for (const [id, entry] of this.pendingBatches.entries()) {
          if (entry.shardId === s) {
            this.pendingBatches.delete(id);
            entry.reject(err);
          }
        }
      });

      readyPromises.push(
        new Promise((resolve) => {
          worker.once('online', resolve);
        })
      );
      this.workers.push(worker);
    }
    await Promise.all(readyPromises);
    this.started = true;
  }

  async broadcastSnapshot(snapshot) {
    if (!this.started) await this.start();
    const promises = this.workers.map((worker) => {
      const requestId = `snap_${++this.seq}`;
      return new Promise((resolve, reject) => {
        this.pendingControl.set(requestId, { resolve, reject });
        worker.postMessage({ type: 'PUT_SNAPSHOT', requestId, snapshot });
      });
    });
    await Promise.all(promises);
  }

  async dispatchShardBatch(shardId, jobs) {
    if (!this.started) await this.start();
    if (jobs.length === 0) return [];
    const batchId = `batch_${++this.seq}`;
    const worker = this.workers[shardId];
    return new Promise((resolve, reject) => {
      this.pendingBatches.set(batchId, { shardId, resolve, reject });
      worker.postMessage({ type: 'PRICE_BATCH', batchId, jobs });
    });
  }

  async getShardStats() {
    if (!this.started) return [];
    const promises = this.workers.map((worker) => {
      const requestId = `stats_${++this.seq}`;
      return new Promise((resolve, reject) => {
        this.pendingControl.set(requestId, { resolve, reject });
        worker.postMessage({ type: 'STATS', requestId });
      });
    });
    const res = await Promise.all(promises);
    return res.map((r) => r.stats).sort((a, b) => a.shardId - b.shardId);
  }

  async shutdown() {
    if (!this.started) return;
    await Promise.all(this.workers.map((w) => w.terminate()));
    this.workers = [];
    this.started = false;
  }
}
