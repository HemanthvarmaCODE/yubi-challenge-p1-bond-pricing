/**
 * C3 Partition Router:
 * - Consistent hashing ring with virtual nodes keyed by instrument (termSheetHash)
 * - Hot-instrument detection & multi-shard replication ("hot instruments copied to several shards")
 */

function fnv1a32(str, seed = 2166136261) {
  let hash = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

export class ConsistentHashRouter {
  constructor(shardCount = 4, options = {}) {
    this.shardCount = Math.max(1, shardCount);
    this.vnodesPerShard = options.vnodesPerShard ?? 128;
    this.hotThreshold = options.hotThreshold ?? 25;
    this.hotReplicaCount = Math.min(this.shardCount, options.hotReplicaCount ?? 3);

    this.ring = []; // sorted array of { token, shardId }
    this.instrumentHits = new Map(); // termSheetHash -> hitCount
    this.hotCursor = new Map(); // termSheetHash -> round-robin offset
    this.shardLoads = new Array(this.shardCount).fill(0);
    this.hotRoutedCount = 0;
    this.totalRouted = 0;

    this._buildRing();
  }

  _buildRing() {
    this.ring = [];
    for (let s = 0; s < this.shardCount; s++) {
      for (let v = 0; v < this.vnodesPerShard; v++) {
        const token = fnv1a32(`shard:${s}:vnode:${v}`);
        this.ring.push({ token, shardId: s });
      }
    }
    this.ring.sort((a, b) => a.token - b.token);
  }

  _lookupRingIndex(token) {
    let lo = 0;
    let hi = this.ring.length - 1;
    if (token > this.ring[hi].token || token <= this.ring[0].token) {
      return 0;
    }
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.ring[mid].token < token) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * Return up to `k` distinct shard IDs starting from the consistent hash position.
   */
  getCandidateShards(termSheetHash, k = 1) {
    const token = fnv1a32(termSheetHash);
    let idx = this._lookupRingIndex(token);
    const chosen = [];
    const seen = new Set();
    for (let step = 0; step < this.ring.length && chosen.length < k; step++) {
      const shardId = this.ring[(idx + step) % this.ring.length].shardId;
      if (!seen.has(shardId)) {
        seen.add(shardId);
        chosen.push(shardId);
      }
    }
    return chosen;
  }

  /**
   * Route a job (or weighted by waiter count) to a shard.
   * Hot instruments replicate across `hotReplicaCount` shards and balance across them.
   */
  route(termSheetHash, demandWeight = 1) {
    const prevHits = this.instrumentHits.get(termSheetHash) || 0;
    const hits = prevHits + demandWeight;
    this.instrumentHits.set(termSheetHash, hits);
    this.totalRouted++;

    let targetShard;
    let isHot = false;

    if (hits >= this.hotThreshold && this.hotReplicaCount > 1) {
      isHot = true;
      this.hotRoutedCount++;
      const candidates = this.getCandidateShards(termSheetHash, this.hotReplicaCount);
      // Pick least-loaded among the K replica shards, tie-breaking by round-robin cursor
      const cursor = this.hotCursor.get(termSheetHash) || 0;
      let bestShard = candidates[cursor % candidates.length];
      let bestLoad = this.shardLoads[bestShard];
      for (let i = 0; i < candidates.length; i++) {
        const cand = candidates[(cursor + i) % candidates.length];
        if (this.shardLoads[cand] < bestLoad) {
          bestLoad = this.shardLoads[cand];
          bestShard = cand;
        }
      }
      this.hotCursor.set(termSheetHash, (cursor + 1) % candidates.length);
      targetShard = bestShard;
    } else {
      targetShard = this.getCandidateShards(termSheetHash, 1)[0];
    }

    this.shardLoads[targetShard]++;
    return { shardId: targetShard, isHot };
  }

  /**
   * Measure key movement fraction if a shard is added (consistent hashing invariant check).
   */
  simulateScaleMoveFraction(sampleKeys, newShardCount) {
    const nextRouter = new ConsistentHashRouter(newShardCount, { vnodesPerShard: this.vnodesPerShard });
    let moved = 0;
    for (const k of sampleKeys) {
      const oldPrimary = this.getCandidateShards(k, 1)[0];
      const newPrimary = nextRouter.getCandidateShards(k, 1)[0];
      if (oldPrimary !== newPrimary) moved++;
    }
    return sampleKeys.length > 0 ? moved / sampleKeys.length : 0;
  }

  stats() {
    let hotInstruments = 0;
    for (const hits of this.instrumentHits.values()) {
      if (hits >= this.hotThreshold) hotInstruments++;
    }
    return {
      shardCount: this.shardCount,
      vnodesPerShard: this.vnodesPerShard,
      totalRouted: this.totalRouted,
      hotThreshold: this.hotThreshold,
      hotReplicaCount: this.hotReplicaCount,
      hotInstrumentsDetected: hotInstruments,
      hotRoutedJobs: this.hotRoutedCount,
      shardLoads: [...this.shardLoads]
    };
  }
}
