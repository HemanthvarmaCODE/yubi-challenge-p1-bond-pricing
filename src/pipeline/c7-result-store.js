/**
 * C7 Result Store:
 * - Keyed by canonical input hash (pricingKey)
 * - Partitioned across P independent buckets
 * - O(1) LFU (Least Frequently Used) eviction per partition ("evicted by access frequency")
 */

class LfuBucket {
  constructor(capacity) {
    this.capacity = capacity;
    this.entries = new Map(); // key -> { value, freq }
    this.freqSets = new Map(); // freq -> Set<key>
    this.minFreq = 0;
  }

  get(key) {
    const node = this.entries.get(key);
    if (!node) return null;
    this._touch(key, node);
    return node.value;
  }

  _touch(key, node) {
    const oldFreq = node.freq;
    const oldSet = this.freqSets.get(oldFreq);
    oldSet.delete(key);
    if (oldSet.size === 0) {
      this.freqSets.delete(oldFreq);
      if (this.minFreq === oldFreq) {
        this.minFreq = oldFreq + 1;
      }
    }
    const newFreq = oldFreq + 1;
    node.freq = newFreq;
    let newSet = this.freqSets.get(newFreq);
    if (!newSet) {
      newSet = new Set();
      this.freqSets.set(newFreq, newSet);
    }
    newSet.add(key);
  }

  put(key, value) {
    if (this.capacity <= 0) return false;
    const existing = this.entries.get(key);
    if (existing) {
      existing.value = value;
      this._touch(key, existing);
      return false;
    }

    let evicted = false;
    if (this.entries.size >= this.capacity) {
      const minSet = this.freqSets.get(this.minFreq);
      const evictKey = minSet.values().next().value;
      minSet.delete(evictKey);
      if (minSet.size === 0) {
        this.freqSets.delete(this.minFreq);
      }
      this.entries.delete(evictKey);
      evicted = true;
    }

    this.entries.set(key, { value, freq: 1 });
    let set1 = this.freqSets.get(1);
    if (!set1) {
      set1 = new Set();
      this.freqSets.set(1, set1);
    }
    set1.add(key);
    this.minFreq = 1;
    return evicted;
  }

  size() {
    return this.entries.size;
  }
}

export class PartitionedLfuResultStore {
  constructor(options = {}) {
    this.partitions = options.partitions ?? 16;
    this.maxEntries = options.maxEntries ?? 16384;
    const perBucket = Math.max(1, Math.ceil(this.maxEntries / this.partitions));
    this.buckets = Array.from({ length: this.partitions }, () => new LfuBucket(perBucket));

    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  _bucketIndex(pricingKey) {
    // pricingKey is hex SHA-256; take first 4 hex chars mod partitions
    const prefix = parseInt(pricingKey.slice(0, 6), 16);
    return prefix % this.partitions;
  }

  get(pricingKey) {
    const bucket = this.buckets[this._bucketIndex(pricingKey)];
    const val = bucket.get(pricingKey);
    if (val !== null) {
      this.hits++;
      return val;
    }
    this.misses++;
    return null;
  }

  put(pricingKey, resultRecord) {
    const bucket = this.buckets[this._bucketIndex(pricingKey)];
    const evicted = bucket.put(pricingKey, resultRecord);
    if (evicted) this.evictions++;
  }

  stats() {
    const totalLookups = this.hits + this.misses;
    let totalEntries = 0;
    for (const b of this.buckets) totalEntries += b.size();
    return {
      partitions: this.partitions,
      maxEntries: this.maxEntries,
      totalEntries,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      hitRate: totalLookups > 0 ? Number((this.hits / totalLookups).toFixed(4)) : 0
    };
  }
}
