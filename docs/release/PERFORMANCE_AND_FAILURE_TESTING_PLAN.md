# MARCO-POLIT — Performance, Scalability & Failure Recovery Testing Plan

**Truthfulness Baseline:** As documented in `docs/CAPACITY_REPORT.md`, only a single-node local smoke benchmark (`tests/load/local-smoke-bench.ts`, concurrency 20: `221–319 req/sec`, `100k` target **NOT TESTED**) has been executed to date. **MARCO-POLIT must NOT advertise 100,000-user capacity until Stage 3/4 progressive staging tests succeed and produce archived reports.**

---

## 1. Separated Performance & Scale Definitions (Part 8.1)

| Metric Category | Definition | Why It Must Remain Separate |
| :--- | :--- | :--- |
| **Total Registered Accounts** | Cumulative rows in `users` (`100,000` target). | Mostly drives storage capacity, index size, and email list hygiene; idle users generate zero compute load. |
| **Monthly Active Users (MAU)** | Distinct users authenticating or invoking workspace actions in a 30-day window. | Drives baseline database growth (`usage_events`, `audit_logs`) and retention storage costs. |
| **Daily Active Users (DAU)** | Distinct users active within a 24-hour window. | Drives daily session lookups and connector credential decrypts. |
| **Peak Concurrent Active Users** | Simultaneous active browser/MCP sessions within the same 60-second window (e.g., `1%–5%` of DAU). | Determines stateful connection counts (MCP SSE/Streamable HTTP streams, WebSockets, DB pool size). |
| **Sustained Throughput (RPS)** | Aggregate `req/s` across Auth, Vault, Connectors, Workflows, MCP Gateway, and Telemetry. | Determines API pod horizontal autoscaling, Redis ops/sec, and PostgreSQL primary/replica CPU/IOPS. |

---

## 2. Progressive Staging Load Test Stages (Part 8.2)

Staging tests (`tests/load/k6-one-load.js` on Managed PostgreSQL + Redis + Cloud Run/Kubernetes) must pass sequentially—never jump straight to 100k:

| Stage | Target Simulated Population | Concurrency Profile | Primary Bottlenecks Under Test | Pass Criteria |
| :--- | :--- | :--- | :--- | :--- |
| **Stage A** | `100` registered users | `5–10` VUs | Correctness, auth cookies, Vault decrypts, initial DB queries | `0%` unexpected `5xx`, `p95 < 150ms` |
| **Stage B** | `1,000` registered users | `25–50` VUs | Connection pool saturation, workspace switching, RBAC queries | `0%` unexpected `5xx`, `p95 < 200ms` |
| **Stage C** | `10,000` registered users | `150–250` VUs | Audit log index growth, Redis rate limits, multi-pod MCP session affinity | `0%` unexpected `5xx`, `p95 < 300ms` |
| **Stage D** | `50,000` registered users | `500–1,000` VUs | PgBouncer pooling, read-replica routing, async workflow queue lag | Error rate `< 0.1%`, `p95 < 400ms`, zero connection leaks |
| **Stage E** | `100,000` registered users | `1,500+` VUs + `20` min soak | Memory leak detection, connection churn, billing webhook bursts, cross-tenant check under load | Stable RSS memory, zero cross-tenant leak, all SLOs met |

---

## 3. Mandatory Load Test Report Schema (Part 8.3)

No performance report is valid unless every run archives a timestamped report containing:
1. **Git Commit SHA & Release Tag**
2. **Infrastructure Topology** (API pod count/vCPU/RAM, PostgreSQL tier & PgBouncer pool size, Redis tier, region)
3. **Seeded Data Volume** (users, workspaces, vault keys, audit log rows)
4. **k6 Scenario Script & Exact Command**
5. **Measured Results:** RPS, `p50 / p95 / p99` latency per endpoint group, HTTP error breakdown (`4xx` vs `5xx`), peak DB CPU/connections, Redis latency, pod RSS memory
6. **Failures & Mitigations Found** + re-run confirmation after fix.

---

## 4. Failure & Recovery Test Matrix (Part 8.4)

Each chaos/failure test below must be executed and signed off in staging before GA:

| Component | Failure Scenario | Expected Safe Behavior | Recovery & Verification Check | Current Test Status |
| :--- | :--- | :--- | :--- | :--- |
| **Database** | Primary unavailable / connection drop | API fails fast cleanly with `503` + correlation ID; zero silent partial writes | Managed failover restores connectivity `< 60s`; zero data corruption | Pending managed PostgreSQL staging |
| **Redis** | Cache/rate-limiter/session store unreachable | Graceful fallback or controlled `503` (never bypasses auth/tenant checks) | Reconnects automatically without pod crash loop | Pending Redis staging |
| **Background Queue / Workers** | Worker crash mid-workflow or backlog spike | `workflow_executions` remains idempotent (`idempotency_key`); failed steps logged cleanly | Restarted worker drains queue without duplicate side effects | Pending out-of-process worker setup |
| **AI Model Providers** | Gemini/OpenAI/Anthropic 429/5xx or timeout | Per-provider 30s circuit breaker opens (`server/models.ts`); `/api/v1/status` reports `degraded` | Requests fail cleanly with actionable error; breaker half-opens after cooldown | Unit logic implemented; live chaos test pending |
| **Connected Apps / Webhooks** | Slow external API or malformed payload | 15s `AbortSignal.timeout`, 64 KB output truncation, redirects blocked | API worker threads stay responsive; audit log records failure | Verified locally (`tests/egress-and-tools.test.ts`) |
| **Secret / KMS Service** | Missing or unreachable Master KEK / KMS | Fails closed (`VaultCryptoError`), never logs plaintext or falls back to weak cipher in production | Restore KEK/KMS permission; `/api/v1/status` recovers from `outage` | Unit test verified (`tests/vault.test.ts`) |
| **File / Object Storage** | S3/GCS bucket permission or latency fault | Upload/export returns clean retryable error without partial orphan records | Verify checksum & retry idempotency | Pending S3/GCS integration |
| **DNS / TLS** | Certificate near-expiry or DNS propagation mismatch | HSTS enforced; monitoring alerts 30 days prior to TLS cert expiry | Automated ACME/Cloud Managed Cert renewal tested | Pending custom domain cutover |
