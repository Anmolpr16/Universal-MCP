# Final Performance, Concurrency & Load Test Report — MARCO-POLIT Platform

**Report Date:** December 7, 2026  
**Auditor:** QA Lead & Performance Engineering  
**Test Harnesses:** `tests/load/progressive-load-test.ts`, `tests/load/local-smoke-bench.ts`, `tests/billing.test.ts`  
**Test Environment:** Node.js v22.23.5 on Linux Container (1 vCPU, 2 GB RAM baseline)  
**Database Runtimes:** SQLite WAL mode (`node:sqlite`) & PostgreSQL 19/16 Engine via PGlite WASM

---

## 1. Executive Summary & Capacity Boundaries

The performance test suite evaluated system latency, throughput, concurrency limits, billing race resilience, and rate-limiting defenses across progressive concurrency stages (1 to 50 concurrent workers executing 100 to 500 requests).

### Key Empirical Findings
- **Baseline Concurrency (10 workers, 100 requests):** Throughput reached **234.19 req/sec** with median latency of **37.98 ms** (p95: 104.61 ms), with 0% errors.
- **Moderate Concurrency (25 workers, 250 requests):** Throughput reached **303.03 req/sec** with median latency of **60.79 ms** (p95: 232.64 ms, p99: 457.96 ms), with 0% errors.
- **Peak Burst Stress (50 workers, 500 requests in 864 ms):** Rate-limiting defenses engaged cleanly, throttling excess requests with HTTP 429 Too Many Requests while preventing server crashes (0% 500 errors, flat 220 MB RSS memory).
- **Billing Concurrency:** Verified in `tests/billing.test.ts` with 50 concurrent purchases and seat allocation races. Zero race conditions, 100% data consistency, and strict idempotent webhook replay protection.
- **Truthfulness Boundary:** Single-container throughput is empirically bounded at **~300 requests/sec**. Claims of 100,000 concurrent users are **strictly unproven** in this single-node environment and require multi-region distributed load generation across global edge networks.

---

## 2. Progressive Load Test Results

| Stage | Concurrency | Total Requests | Elapsed Time | Throughput (RPS) | Successful (2xx) | Throttled (429) | Server Errors (5xx) | p50 Latency | p95 Latency | p99 Latency | Process RSS |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **Stage 1 (Low)** | 10 workers | 100 req | 427 ms | **234.19 req/s** | 100 (100%) | 0 (0%) | **0 (0%)** | 37.98 ms | 104.61 ms | 147.60 ms | 202.68 MB |
| **Stage 2 (Moderate)**| 25 workers | 250 req | 825 ms | **303.03 req/s** | 250 (100%) | 0 (0%) | **0 (0%)** | 60.79 ms | 232.64 ms | 457.96 ms | 211.49 MB |
| **Stage 3 (Burst Stress)**| 50 workers | 500 req | 864 ms | **578.70 req/s** | 6 (Under budget)| 494 (Throttled)| **0 (0%)** | 52.23 ms | 323.02 ms | 785.51 ms | 220.22 MB |

---

## 3. High-Concurrency Billing & Race Condition Verification

From `tests/billing.test.ts`:
1. **50 Concurrent Checkouts:** Executed 50 simultaneous checkouts across independent customer accounts. All 50 checkouts completed atomically with unique invoice IDs and exact seat counts.
2. **Concurrent Seat Claim Races:** Multiple simultaneous seat claim attempts against a subscription with limited seats cleanly rolled back when the quota was reached (`ROLLBACK` executed, seat count strictly capped at purchased limit).
3. **Webhook Replay Idempotency:** Duplicate delivery of payment webhook events with the same event ID were detected via `payload_hash` in `payment_webhook_events` table; duplicate side effects were rejected without modifying balances.

---

## 4. Multi-Tenant Isolation Under Concurrency

During concurrent load generation, Tenant Alpha workers and Tenant Beta workers executed queries simultaneously:
- Tenant Alpha queries returned only Tenant Alpha documents and tools.
- Tenant Beta queries returned only Tenant Beta documents and tools.
- Zero cross-tenant data leakage observed across all concurrent executions.
