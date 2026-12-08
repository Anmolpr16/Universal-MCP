# MARCO-POLIT — Reliability SLOs, Monitoring, Alerting & Backup Strategy

**Current Runtime Baseline:** Single-node metrics live in `server/telemetry.ts` (`MARCO-POLIT Monitor`), health/status endpoints expose `/api/v1/health` and `/api/v1/status`, and data resides in local SQLite WAL (`./data/marco-polit.db`) until Managed PostgreSQL cutover.

---

## 1. Service-Level Objectives (SLOs) & Error Budget Policy (Part 9.1)

Target production SLOs (measured monthly once deployed on HA PostgreSQL + Redis + multi-pod hosting):

| SLI / Journey | Production SLO Target | Error Budget (30 Days) | Measurement Source |
| :--- | :--- | :--- | :--- |
| **API Control Plane Availability** | `99.9%` successful non-5xx responses (`< 43.2m` downtime/mo) | `0.1%` | Load balancer + `/api/v1/health` synthetic probes |
| **Auth & Session Flows (`login`, `me`, `switch`)** | `99.95%` availability; `p95 < 200ms` | `0.05%` | External synthetic checks + HTTP telemetry |
| **MCP Gateway Tool Dispatch** | `99.9%` protocol availability; `p95 < 350ms` (excluding external third-party API latency) | `0.1%` | Gateway JSON-RPC metrics |
| **Checkout & Webhook Processing** | `99.95%` idempotent ledger + signature verification accuracy | `0.05%` | Billing audit & webhook ledger |

**Error Budget & Release-Freeze Policy:**
- If **>50%** of the monthly error budget is burned within 7 days, non-essential feature deployments are paused to prioritize reliability fixes.
- If **100%** of the monthly error budget is exhausted, a **full feature release freeze** takes effect (only critical security patches and reliability fixes may deploy) until root-cause items close and availability stabilizes for 7 consecutive days.

---

## 2. Production Dashboards & Telemetry Integration (Part 9.2)

Currently active in `server/telemetry.ts` (in-process `GET /api/v1/workspaces/:workspaceId/monitor`):
- HTTP request counts, `p50 / p95 / p99` latency, status buckets (`2xx/3xx`, `4xx`, `5xx`), `401/403` security denial counts, process uptime, RSS memory, and per-provider AI circuit breakers.

**Required External Production Dashboards (Before Stage 3/4):**
Export structured JSON logs + OpenTelemetry metrics to Cloud Monitoring / Grafana / Datadog covering:
1. **API Latency & Error Rate** by route group and status code
2. **Database Connections, Query Latency & Lock Wait**
3. **Redis Hit Rate & Rate-Limit Rejections (`429`)**
4. **Auth Failure & Cross-Tenant Denial (`403`) Anomaly Spike**
5. **AI Provider Timeout / Circuit-Breaker Open Events**
6. **Connector & Custom Studio Egress Block Events (`EGRESS_BLOCKED`)**
7. **Billing Webhook Failures & Grace-Period Subscriptions**

---

## 3. Alerting & Privacy Rules (Part 9.3)

| Alert | Trigger Threshold | Severity | Destination |
| :--- | :--- | :--- | :--- |
| **Service Down** | `/api/v1/health` fails 2 consecutive checks from 2 regions | `SEV-1` | On-call pager / SMS + Incident channel |
| **Elevated 5xx Rate** | `> 1%` 5xx rate over 5 minutes | `SEV-1` | On-call pager |
| **Auth / Tenant Denial Surge** | `> 50` `403` or `429 ACCOUNT_LOCKED` events/min | `SEV-2` | Security & Engineering alert channel |
| **AI / DB / Webhook Degradation** | DB pool > 85% OR webhook failure > 0 OR circuit open > 5m | `SEV-2` | Engineering alert channel |

**Strict Zero-Secret / Non-PII Alert Policy:** Alerts must include only `correlationId`, workspace ID (never customer emails in public Slack/Discord rooms), route name, error code, and numeric metric—**never Vault secrets, session tokens, PAT prefixes, or prompt bodies**.

---

## 4. Backup, PITR & Verified Restore Drill Procedure (Part 9.4)

| Data Store | Backup Frequency | Retention | Encryption | Target RPO | Target RTO |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Production PostgreSQL** | Automated daily snapshot + continuous WAL Point-in-Time Recovery (PITR) | `35 days` daily snapshots; monthly archival snapshot (`1 year` if legally required) | AES-256 cloud storage + KMS key separated from primary project IAM | `<= 5 minutes` | `<= 60 minutes` |
| **Vault Master KEK (`KMS`)** | Multi-region Cloud KMS replication + break-glass escrow procedure | Versioned keys retained while any ciphertext exists | Hardware/Cloud HSM | `0` (immutable key versions) | `<= 15 minutes` |
| **Object Storage (Exports/Artifacts)** | Bucket versioning + cross-region replication | `30–90 days` per lifecycle policy | SSE-KMS | `<= 15 minutes` | `<= 60 minutes` |

**Mandatory Restore Drill Protocol (Required Before Stage 4 GA & Quarterly Thereafter):**
1. Provision an isolated staging PostgreSQL instance in a separate clean environment.
2. Restore the latest snapshot + WAL replay to `T - 15 minutes`.
3. Attach the test `ONE_VAULT_MASTER_KEY` / staging KMS key and verify:
   - Row counts across `users`, `workspaces`, `vault_credentials`, `subscriptions`, `audit_logs`
   - Random sample decryption of test Vault credentials succeeds (proving KEK + AAD compatibility)
   - Application `/api/v1/health` and `/api/v1/status` return `alpha_operational` / `operational`.
4. Archive the drill date, operator name, measured restore duration (RTO), and row verification result—never claim backups work unless this drill passes.
