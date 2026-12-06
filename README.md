# Yubi High-Precision Bond Pricing Engine (Problem 1)

Deterministic, high-throughput fixed-income pricing engine implementing the **C1–C9 Shared-Nothing Sharded Architecture**. Handles institutional bond term sheets, exact calendar-aware day-count fractions, immutable versioned market snapshots, dual **Fast (`Float64`) / Exact (`BigInt 10^18`)** pricing modes, and per-customer **Price Elasticity of Demand**.

## Repository Structure

```text
.
├── README.md                 # Architecture, setup & one-command execution
├── SUBMISSION.md             # Technical write-up (< 800 words, Yubi 8-section template)
├── Dockerfile                # Reproducible pinned production container (Node 24.14.1-alpine)
├── docker-compose.yml        # Optional full MERN stack with MongoDB 7
├── Makefile                  # Convenience targets (`make run`, `make test`, `make server`)
├── package.json              # Strictly pinned dependency versions
├── package-lock.json         # Deterministic dependency lockfile
├── scripts/
│   └── build-ui.js           # esbuild bundler for the React 19 dashboard
├── src/
│   ├── engine/               # Pure financial math & C4/C5/C6 primitives
│   │   ├── exact-decimal.js  # 18-digit BigInt fixed-point decimal (24-digit guard)
│   │   ├── day-count.js      # ACT/360, ACT/365F, ACT/ACT_ICMA, ACT/ACT_ISDA, 30/360_US, 30E/360, 30E/360_ISDA
│   │   ├── canonical.js      # Term-sheet normalization & SHA-256 canonical keys
│   │   ├── c4-static-schedule.js # Cash-flow schedules + per-shard LRU cache
│   │   ├── c5-snapshot.js    # Immutable content-hashed market snapshots & curve interpolation
│   │   └── c6-pricing-core.js# Dual Fast (Float64) & Exact (BigInt) pricing, YTM/YTW, Duration, Convexity, DV01
│   ├── pipeline/             # C1-C3, C7-C9 orchestration & customer elasticity
│   │   ├── c1-admission.js   # Per-request validation, bounded queues, interactive/bulk lanes, 429 backpressure
│   │   ├── c2-dedup.js       # Canonical key batch deduplication & in-flight Singleflight coalescing
│   │   ├── c3-router.js      # Consistent hashing ring + hot-instrument multi-shard replication
│   │   ├── c7-result-store.js# Partitioned O(1) LFU result cache keyed by input hash
│   │   ├── c8-elasticity.js  # Per-customer settlement carry, position risk & demand elasticity curves
│   │   ├── c9-verification.js# Off-hot-path Exact-Mode sampling, invariant checks & alerts
│   │   └── orchestrator.js   # End-to-end C1-C9 pipeline coordinator
│   ├── workers/
│   │   ├── shard-worker.js   # Shared-nothing worker_threads shard (C4 + C5 + C6)
│   │   └── shard-pool.js     # Worker pool lifecycle & snapshot broadcast
│   ├── storage/
│   │   └── persistence.js    # Cold-path MongoDB adapter with zero-dependency in-memory fallback
│   ├── data/
│   │   └── sample-workload.js# Institutional bond catalog & Zipf-skewed 10K burst generator
│   ├── cli/
│   │   └── evaluate.js       # End-to-end evaluation & 10K benchmark CLI
│   ├── ui/                   # React 19 Workbench, C1-C9 Burst Telemetry & Snapshot UI
│   └── server.js             # Express 5 REST API & React dashboard server
└── tests/                    # Automated unit, edge-case, invariant & API integration suites
    ├── day-count-and-math.test.js
    ├── pricing-invariants.test.js
    ├── pipeline-c1-c9.test.js
    └── api-integration.test.js
```

## Technology Stack

- **Runtime & Workers:** Node.js (`>= 20`, container pinned to `24.14.1-alpine`) with `worker_threads`
- **Backend API:** Express `5.1.0`
- **Frontend UI:** React `19.1.0` + `esbuild` `0.25.4`
- **Cold-Path Persistence:** MongoDB `6.16.0` driver (automatic in-memory fallback when `MONGO_URI` is unset)
- **Testing:** Native Node.js test runner (`node --test`)

## Architectural Execution Flow (C1–C9)

```text
Customers (10K burst)
  └─▶ C1 Admission (validate per-item, interactive/bulk bounded lanes, 429 backpressure)
        └─▶ C2 Dedup & Canonicalizer (SHA-256 key, collapse duplicates & Singleflight)
              ├─▶ C7 Result Store HIT ──────────────────────────────────────┐
              └─▶ C3 Partition Router (consistent hash + hot-key replicas)  │
                    └─▶ Shard Worker x N (shared-nothing worker_threads)    │
                          ├─ C4 Static Layer (cached cash-flow schedules)   │
                          ├─ C5 Market Snapshot (immutable, version-pinned) │
                          └─ C6 Pricing Core (Fast Float64 + Exact BigInt)  │
                                └─▶ C7 Result Store (16-bucket LFU) ────────┤
                                      ├──(async sample)──▶ C9 Verification  │
                                      └──────────────────────────▶ C8 Per-Customer Layer (Qty, Settlement, Elasticity)
                                                                       └─▶ Responses
```

## One-Command Execution Routine

Run the full containerized build and end-to-end 10,000-request evaluation (completes well under 3 minutes):

```bash
make run
```

Equivalent direct Docker command:

```bash
docker build -t yubi-bond-engine . && docker run --rm yubi-bond-engine
```

Or install and execute locally with Node.js (`>= 20`):

```bash
npm ci && npm run build:ui && npm test && npm run evaluate
```

## Interactive Dashboard & REST API

Build the UI and start the Express + React server locally:

```bash
npm run build:ui
npm start
# Open http://localhost:3000
```

Or launch with MongoDB 7 via Docker Compose:

```bash
docker compose up --build
```

### Environment Variables (All Optional)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP port for Express API & React dashboard |
| `SHARD_COUNT` | `4` (or CPU-bounded) | Number of shared-nothing `worker_threads` shards |
| `VERIFICATION_RATE` | `0.1` (server) / `0.25` (CLI) | C9 off-hot-path Exact-Mode sampling rate (`0`–`1`) |
| `MONGO_URI` | `""` (in-memory fallback) | Optional MongoDB connection string for cold-path persistence |
| `MONGO_DB` | `yubi_bond_engine` | MongoDB database name when `MONGO_URI` is set |

### Key API Endpoints

- `GET /api/v1/health` — Service health, active shards, latest snapshot version, persistence mode
- `GET /api/v1/instruments` / `POST /api/v1/instruments` — List or register normalized bond term sheets
- `POST /api/v1/price` — Interactive single bond pricing, C4 schedule, and C8 demand elasticity curve
- `POST /api/v1/price/batch` — Bulk pricing lane with per-item error isolation
- `POST /api/v1/benchmark/10k` — Live multi-thousand-request C1–C9 burst benchmark
- `GET /api/v1/metrics` — C1–C9 telemetry, latency percentiles, shard loads, cache hit rates
- `GET /api/v1/snapshots` / `POST /api/v1/snapshots` — Inspect or publish immutable C5 market snapshots
- `GET /api/v1/verification` / `POST /api/v1/verification/sampling` — C9 Exact-Mode audit logs and live sampling control
