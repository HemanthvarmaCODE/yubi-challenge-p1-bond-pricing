**Submission Header:** Problem 1 – High-Precision Bond Pricing Engine  
**Candidate Name:** Mudunuri Hemanth Varma  
**Institution & Roll Identifier:** VIT Vellore | 23BCI0133  
**GitHub Repository Link:** https://github.com/HemanthvarmaCODE/yubi-challenge-p1-bond-pricing  
**Target Commit Hash:** `dcb0f1413aacc863ee86c63bc8fd62144dedcb89`  

## 1. Problem Definition
Institutional fixed-income desks must price thousands of concurrent requests across diverse instruments (fixed, zero-coupon, step-up, floating-rate, amortizing, callable) under strict calendar, day-count, and compounding rules. The core engineering challenge is combining **high-throughput burst scaling** with **deterministic decimal precision**—preventing IEEE-754 rounding drift, eliminating redundant work across duplicate requests, isolating interactive latency from bulk batches, and modeling per-customer **price elasticity of demand**.

## 2. Solution Approach with Use Case
A user submits either an interactive single-bond valuation or a 10K-order bulk burst:
1. **Validate & Isolate:** Requests supply an `instrumentId` or term sheet, `valuationDate`, `settlementDate`, `quantity`, and optional `demandParams`. Invalid items fail individually (`400`) without aborting batch peers.
2. **Deduplicate & Route:** Duplicate requests sharing `(termSheet, snapshotVersion, valuationDate, config)` collapse into one shard job via SHA-256 keys.
3. **Price & Project Elasticity:** Workers compute clean/dirty price, accrued interest, YTM/YTW, duration, convexity, and DV01; the customer layer computes settlement carry and demand elasticity curves $Q(P)$.
- **Tech Stack Decision:** Uses **Node.js + Express 5 + React 19** with `worker_threads` shards, confining **MongoDB** to cold-path persistence with an automatic in-memory fallback so network/BSON overhead never touches the C4–C7 hot path.

## 3. User Interface Design
A **React 19** dashboard (`src/ui/App.jsx`, bundled via `esbuild`) provides a live engine health pill, toast feedback, and three views:
- **Workbench:** Configures bond structures, 7 day-count rules, `fast`/`exact` modes, settlement dates, and elasticity models; runs side-by-side Fast vs. Exact parity checks; renders KPIs, C4 schedules, and a hoverable SVG demand curve across $\pm 50\text{ bps}$ shocks.
- **C1–C9 & Burst:** Executes 2.5K/10K/25K bursts, displaying `p50`/`p95`/`p99` latency, C2 collapse, C3 shard load bars, C7 LFU hits, C9 sampling controls, and parity audit logs.
- **Snapshots:** Plots multi-curve zero rates and publishes shocked immutable C5 snapshots (`-50` to `+50 bps`).

## 4. System Architecture & Technical Approach
Implementing **C1–C9**:
- **C1 Admission (`c1-admission.js`):** Bounded `interactive` (16:1 priority) and `bulk` $O(1)$ head-pointer queues with `429` backpressure.
- **C2 Dedup (`c2-dedup.js`):** SHA-256 canonical key coalescing batch duplicates and Singleflight waiters.
- **C3 Router (`c3-router.js`):** 128-vnode FNV-1a consistent hash ring; hot instruments replicate across $K$ least-loaded shards.
- **C4 Static Layer (`c4-static-schedule.js`):** Per-shard LRU cache storing exact rational day-count fractions (`ACT/360`, `ACT/365F`, `ACT/ACT_ICMA`, `ACT/ACT_ISDA`, `30/360_US`, `30E/360`, `30E/360_ISDA`) and holiday-adjusted schedules.
- **C5 Snapshot (`c5-snapshot.js`):** Deep-frozen SHA-256 versioned curves (`LOG_LINEAR_DF`, `LINEAR`) replicated read-only per shard.
- **C6 Pricing Core (`c6-pricing-core.js`, `exact-decimal.js`):** Dual **Fast** (`Float64`, Newton-Raphson/bisection) and **Exact** (`BigInt` $10^{18}$ fixed-point, $10^{24}$ guard precision, Banker's rounding, argument-reduced `exp`/`ln`).
- **C7 Result Store (`c7-result-store.js`):** 16-bucket partitioned $O(1)$ LFU cache.
- **C8 Customer Layer (`c8-elasticity.js`):** Settlement carry, position DV01, and `isoelastic`/`linear`/`logistic` elasticity.
- **C9 Verification (`c9-verification.js`):** Off-hot-path Exact-Mode sampler and invariant auditor.

## 5. Invariants, Concurrency & Edge Conditions
- **Invariants:** `|Clean + Accrued - Dirty| < 1e-11`; Fast/Exact parity `< 1e-8`; price-yield monotonicity; positive duration/convexity; `YTW <= YTM`; shared-nothing shards; immutable snapshot pinning.
- **Automated Suite (20 tests, 4 files):** Covers leap-year `ACT/ACT_ISDA` splits, ICMA stubs, Feb-EOM `30/360_US`, `MODIFIED_FOLLOWING`, `-0.75%` and `150%` yields, ex-dividend negative accrued interest, matured bonds, C9 corruption detection, and Express 5 REST API integration.

## 6. Empirical Benchmarks & Performance Metrics
Verified on Windows, Node.js `v24.16.0`, 4 `worker_threads` shards, Zipf-skewed workload, `in-memory` persistence:
- **Catalog Parity (7 types):** Max dirty error `9.95e-14`.
- **10K Burst (120 instruments):** `527.60 ms` (`18,954 req/s`), `96.1%` dedup collapse (`233` unique jobs), shards `[62, 61, 62, 62]`, `p50 = 0.0528 ms`, `p99 = 3.3715 ms`.
- **2K Warm Retry (C7 LFU):** `84.06 ms` (`23,791 req/s`), `2,000/2,000` hits.
- **100K 10x Stress (1,200 instruments):** `4,300.27 ms` (`23,254 req/s`), `96.99%` dedup (`2,392` jobs), shards `[601, 601, 602, 602]`, `p50 = 0.0430 ms`, `p99 = 2.1954 ms`.
- **C9 Audits:** `57/57` (10K, max dirty error `2.27e-13`) and `599/599` (100K, max dirty error `3.41e-13`).

## 7. Trade-Off Analysis & Scalability Limits
- **Trade-Offs:** Off-hot-path C9 Exact sampling preserves sub-millisecond `Float64` throughput while auditing precision. Multi-shard hot-key replication trades bounded C4 duplication for balanced CPU utilization.
- **10x Bottlenecks & Remediation:** Above 100K requests, single-coordinator JSON canonicalization (`c2-dedup.js`) and `postMessage` serialization saturate one event loop. Remediation: scale stateless C1/C2/C8 tiers behind an L7 consistent-hash proxy.

## 8. AI Assistance Audit Log (Mandatory)
- **Tools Used:** Gemini 4 Hydrogen (High) in Antigravity IDE.
- **Defects Diagnosed & Fixed:**
  1. **Loopback Isolation in API Integration Tests:** Adding `tests/api-integration.test.js` triggered `EACCES 127.0.0.1` inside sandboxed execution without loopback sockets; diagnosed as environment socket isolation rather than Express failure, verified `20/20` tests pass with loopback enabled.
  2. **O(N²) Queue Draining:** `c1-admission.js` avoids `Array.shift()` via an $O(1)$ head-pointer queue to sustain >23K req/s at 100K scale.
