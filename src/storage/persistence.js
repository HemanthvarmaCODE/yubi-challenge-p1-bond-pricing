import { MongoClient } from 'mongodb';

/**
 * Cold-Path Persistence Adapter (M in MERN):
 * - Strictly OFF the synchronous C4/C5/C6/C7 pricing hot path.
 * - Connects to MongoDB when MONGO_URI is provided; falls back cleanly to
 *   deterministic in-memory storage for zero-dependency single-container runs.
 */
export class PersistenceAdapter {
  constructor(options = {}) {
    this.mongoUri = options.mongoUri ?? process.env.MONGO_URI ?? '';
    this.dbName = options.dbName ?? process.env.MONGO_DB ?? 'yubi_bond_engine';
    this.client = null;
    this.db = null;
    this.mode = 'in-memory';
    this.memory = {
      snapshots: new Map(),
      instruments: new Map(),
      verificationReports: []
    };
  }

  async init() {
    if (!this.mongoUri) {
      this.mode = 'in-memory';
      return { mode: this.mode, connected: false };
    }

    try {
      this.client = new MongoClient(this.mongoUri, {
        serverSelectionTimeoutMS: 2500,
        connectTimeoutMS: 2500
      });
      await this.client.connect();
      this.db = this.client.db(this.dbName);
      await Promise.all([
        this.db.collection('snapshots').createIndex({ snapshotVersion: 1 }, { unique: true }),
        this.db.collection('instruments').createIndex({ instrumentId: 1 }, { unique: true }),
        this.db.collection('verification_logs').createIndex({ timestamp: -1 })
      ]);
      this.mode = 'mongodb';
      return { mode: this.mode, connected: true, dbName: this.dbName };
    } catch (err) {
      this.mode = 'in-memory-fallback';
      this.lastError = err.message;
      if (this.client) {
        await this.client.close().catch(() => {});
        this.client = null;
      }
      return { mode: this.mode, connected: false, error: err.message };
    }
  }

  async saveSnapshot(snapshot) {
    this.memory.snapshots.set(snapshot.snapshotVersion, snapshot);
    if (this.db) {
      await this.db.collection('snapshots').updateOne(
        { snapshotVersion: snapshot.snapshotVersion },
        { $setOnInsert: snapshot },
        { upsert: true }
      );
    }
  }

  async saveInstrument(termSheet) {
    this.memory.instruments.set(termSheet.instrumentId, termSheet);
    if (this.db) {
      await this.db.collection('instruments').updateOne(
        { instrumentId: termSheet.instrumentId },
        { $set: termSheet },
        { upsert: true }
      );
    }
  }

  async saveVerificationReport(report) {
    this.memory.verificationReports.unshift(report);
    if (this.memory.verificationReports.length > 500) {
      this.memory.verificationReports.pop();
    }
    if (this.db) {
      await this.db.collection('verification_logs').insertOne({ ...report });
    }
  }

  status() {
    return {
      mode: this.mode,
      mongoConfigured: Boolean(this.mongoUri),
      storedSnapshots: this.memory.snapshots.size,
      storedInstruments: this.memory.instruments.size,
      storedVerifications: this.memory.verificationReports.length
    };
  }

  async close() {
    if (this.client) {
      await this.client.close().catch(() => {});
      this.client = null;
      this.db = null;
    }
  }
}
