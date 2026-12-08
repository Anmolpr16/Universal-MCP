# MARCO-POLIT Platform Capacity & Load Verification Report

## 1. Scope & Truthfulness Boundary

- **What was tested locally**: Automated unit, integration, concurrency, and single-node HTTP smoke benchmarks running on this container (`Express 4 + Node.js v22 + node:sqlite`).
- **What was NOT tested locally**: Multi-region 100,000-concurrent-user traffic. A single Node process backed by local SQLite cannot sustain 100,000 concurrent virtual users. Reaching 100,000 concurrent users requires horizontally scaled stateless API pods, PostgreSQL 16+ with connection pooling (PgBouncer) and read replicas, Redis-backed distributed rate limiting, and distributed Grafana `k6` execution against staging infrastructure using `tests/load/k6-one-load.js`.

## 2. Measured Single-Node Sandbox Baseline (`tests/load/local-smoke-bench.ts`)

Measured directly against an isolated HTTP server + in-memory WAL SQLite database executing authenticated `POST /api/v1/workspaces/:workspaceId/tools/execute` (`docs.list` across 2 isolated tenants with PAT Bearer auth, RBAC verification, quota check, usage metering, and audit logging per request):

| Metric | Measured Value |
| :--- | :--- |
| Concurrency | 20 concurrent workers |
| Total Authenticated Tool Requests | 300 |
| Wall-Clock Duration | 940 ms |
| Measured Throughput | 319.15 req/sec |
| HTTP 2xx Success | 300 / 300 (100%) |
| HTTP 429 / 5xx Errors | 0 / 0 |
| Latency p50 | 48.79 ms |
| Latency p95 | 184.77 ms |
| Latency p99 | 301.93 ms |
| Latency Max | 351.51 ms |

## 3. Multi-Customer Concurrency Verification (`tests/billing.test.ts`)

- Executed 50 concurrent independent customer registrations (`scryptSync`) followed by 50 concurrent idempotent subscription checkouts (`BEGIN IMMEDIATE` transactional ledger writes): **50/50 succeeded cleanly** with zero invoice collisions or cross-tenant state leakage.
- Executed concurrent seat allocation race against a 2-seat workspace (1 free seat remaining, 3 simultaneous `allocateSeat` requests): **strictly 1 allocated, 2 rejected (`409 SEAT_LIMIT_REACHED`)**.

## 4. Production Path to 100,000-User Scale

1. Switch database driver to PostgreSQL with `db/migrations/001_initial_pg_rls.sql` + `002_full_platform_pg_rls.sql` behind PgBouncer.
2. Externalize `createRateLimiter`, `providerStates` circuit breakers, and `McpGatewayManager` active session state from in-memory `Map` instances into Redis.
3. Run `tests/load/k6-one-load.js` progressively (`PROFILE=baseline`, then `PROFILE=progressive_100k`, `spike`, `soak`) across distributed `k6` load generators against staging.
