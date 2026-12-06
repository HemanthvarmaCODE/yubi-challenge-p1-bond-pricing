import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BondPricingOrchestrator } from './pipeline/orchestrator.js';
import { buildStaticSchedule } from './engine/c4-static-schedule.js';
import { normalizeTermSheet } from './engine/canonical.js';
import { getSampleCatalog, generateDynamicInstruments, generateBurstWorkload } from './data/sample-workload.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

export async function createAppServer(options = {}) {
  const orchestrator = new BondPricingOrchestrator({
    shardCount: options.shardCount ?? Number(process.env.SHARD_COUNT || 4),
    verificationSamplingRate: options.verificationSamplingRate ?? Number(process.env.VERIFICATION_RATE || 0.1)
  });
  await orchestrator.init();

  for (const inst of getSampleCatalog()) {
    orchestrator.registerTermSheet(inst);
  }

  const app = express();
  app.use(express.json({ limit: '30mb' }));
  app.use(express.static(PUBLIC_DIR));

  app.get('/api/v1/health', async (_req, res) => {
    res.json({
      status: 'ok',
      service: 'yubi-bond-pricing-engine',
      shards: orchestrator.shardCount,
      snapshotVersion: orchestrator.snapshotStore.latestVersion,
      persistence: orchestrator.persistence.status()
    });
  });

  app.get('/api/v1/instruments', (_req, res) => {
    res.json({
      count: orchestrator.termSheetRegistry.size,
      instruments: [...orchestrator.termSheetRegistry.values()]
    });
  });

  app.post('/api/v1/instruments', (req, res) => {
    try {
      const normalized = orchestrator.registerTermSheet(req.body);
      res.status(201).json({ ok: true, instrument: normalized });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.get('/api/v1/snapshots', (_req, res) => {
    res.json({
      latestVersion: orchestrator.snapshotStore.latestVersion,
      snapshots: orchestrator.snapshotStore.list()
    });
  });

  app.post('/api/v1/snapshots', async (req, res) => {
    try {
      const snap = await orchestrator.publishSnapshot(req.body);
      res.status(201).json({ ok: true, snapshot: snap });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/v1/price', async (req, res) => {
    try {
      const payload = { ...req.body, lane: req.body?.lane || 'interactive' };
      const out = await orchestrator.processRequests([payload]);
      const item = out.results[0];
      if (!item.ok) {
        return res.status(item.statusCode || 400).json(item);
      }
      if (req.body?.includeSchedule) {
        const ts = payload.termSheet
          ? normalizeTermSheet(payload.termSheet)
          : orchestrator.termSheetRegistry.get(payload.instrumentId);
        const sched = buildStaticSchedule(ts);
        item.schedule = sched.periods;
      }
      return res.json(item);
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/v1/price/batch', async (req, res) => {
    try {
      const requests = Array.isArray(req.body) ? req.body : req.body?.requests;
      if (!Array.isArray(requests)) {
        return res.status(400).json({ ok: false, error: 'Expected JSON array or { requests: [...] }' });
      }
      const tagged = requests.map((r) => ({ ...r, lane: r?.lane || 'bulk' }));
      const out = await orchestrator.processRequests(tagged);
      return res.json(out);
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/v1/benchmark/10k', async (req, res) => {
    try {
      const count = Math.min(25000, Math.max(100, Number(req.body?.count || 10000)));
      const instruments = generateDynamicInstruments(120, 2026);
      const workload = generateBurstWorkload(count, instruments, 2026);
      const out = await orchestrator.processRequests(workload);
      await orchestrator.c9.drain();
      const telemetry = await orchestrator.getTelemetry();
      res.json({
        ok: true,
        summary: out.summary,
        sampleResults: out.results.slice(0, 5),
        telemetry
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.get('/api/v1/metrics', async (_req, res) => {
    const telemetry = await orchestrator.getTelemetry();
    res.json(telemetry);
  });

  app.get('/api/v1/verification', (_req, res) => {
    res.json(orchestrator.c9.stats());
  });

  app.post('/api/v1/verification/sampling', (req, res) => {
    const rate = Number(req.body?.samplingRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
      return res.status(400).json({ ok: false, error: 'samplingRate must be between 0 and 1' });
    }
    orchestrator.c9.setSamplingRate(rate);
    return res.json({ ok: true, samplingRate: orchestrator.c9.samplingRate });
  });

  return { app, orchestrator };
}

const isDirectMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectMain) {
  const port = Number(process.env.PORT || 3000);
  const { app, orchestrator } = await createAppServer();
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`[yubi-bond-engine] Listening on http://localhost:${port} (shards=${orchestrator.shardCount}, persistence=${orchestrator.persistence.mode})`);
  });

  const graceful = async () => {
    server.close();
    await orchestrator.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', graceful);
  process.on('SIGTERM', graceful);
}
