# MARCO-POLIT — Phase 0 Architecture, Security & Implementation Report

**Document Status:** Phase 0 Baseline (Repository Audited) + Phase 1 Foundation Target  
**Audit Date:** 2026-12-07  
**Target Platform:** MARCO-POLIT — Universal AI Connectivity, Intelligence and Digital Work Platform

---

## 1. Current Repository Architecture (Inspected Baseline)

An inspection of the repository prior to any edits shows a minimal Vite + React 19 starter scaffold:

- **Frontend:** React `19.0.1`, Vite `8.3.0`, `@tailwindcss/vite` `4.3.3`, `lucide-react` `0.546.0`, `motion` `12.23.24`. Entry points: `index.html`, `src/main.tsx`, `src/App.tsx` (empty `<div></div>`), `src/index.css` (`@import "tailwindcss";`).
- **Backend / Runtime:** Node.js `v22.23.5` (with built-in `node:sqlite`, `node:crypto`, `node:test`), `express` `4.21.2`, `dotenv` `17.2.3`, `tsx` `4.21.0`, `@google/genai` `2.32.0` (declared `^2.4.0`). No `server.ts`, API routes, authentication, or database existed yet.
- **Database / Infrastructure:** No PostgreSQL instance, Redis server, or `k6` load generator is running inside the local container. `node:sqlite` (`DatabaseSync`) is natively available in Node `v22.23.5`.
- **Security Audit of Initial State:**
  - `.gitignore` excludes `.env*` while keeping `!.env.example`.
  - `.env.example` contains only placeholders (`GEMINI_API_KEY`, `APP_URL`); no secrets are committed in source control.
  - `metadata.json` currently has empty `name` and `description` and declares `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API`.
  - Existing authentication, authorization, tenant isolation, credential encryption, and automated tests: **none**.

---

## 2. Proposed Final Architecture for MARCO-POLIT

MARCO-POLIT separates the **Control Plane** (identity, workspaces, RBAC, vault metadata, entitlements, audit logs) from the **Execution Plane** (model routing, connector workers, MCP Gateway, workflow execution) so a control-plane outage does not corrupt in-flight executions and execution workers never receive broad control-plane privileges.

```
+-----------------------------------------------------------------------------+
|                           EDGE / CLIENT LAYER                               |
|  MARCO-POLIT Web Console (React SPA)   |   External AI Clients (MCP Streamable HTTP)|
+---------------+------------------------------------+------------------------+
                | HTTPS + Cookie/Bearer + CSRF       | HTTPS + Scoped OAuth/PAT
                v                                    v
+-----------------------------------------------------------------------------+
|                         API & GATEWAY LAYER (Stateless)                     |
|  Express / Fastify HTTP API (/api/v1/*)     |   MARCO-POLIT Gateway (MCP Endpoint)  |
|  - Session / Token Verification             |   - Token Audience Validation |
|  - Rate Limiter & Per-Tenant Quotas         |   - Scoped Tool Discovery     |
+---------------+------------------------------------+------------------------+
                |                                    |
     +----------+----------+              +----------+----------+
     |    CONTROL PLANE    |              |   EXECUTION PLANE   |
     +---------------------+              +---------------------+
     | - MARCO-POLIT Core / Auth   |              | - MARCO-POLIT Intelligence  |
     | - MARCO-POLIT Workspace     |              | - MARCO-POLIT Router        |
     | - MARCO-POLIT Guard (RBAC)  |   Scoped     | - MARCO-POLIT Tools         |
     | - MARCO-POLIT Vault (KMS)   |---Task-----> | - MARCO-POLIT Bridge (MCP)  |
     | - MARCO-POLIT Billing       |   Token      | - MARCO-POLIT Connect       |
     | - MARCO-POLIT Logs (Audit)  |              | - MARCO-POLIT Flow (Queue)  |
     +----------+----------+              +----------+----------+
                |                                    |
                v                                    v
+-------------------------------+     +---------------------------------------+
|  DATA & SECRET STORAGE        |     |  ISOLATED WORKER POOL & EGRESS PROXY  |
|  - PostgreSQL (+ RLS)         |     |  - Bounded CPU/Memory/Timeouts        |
|  - Redis (Tenant-Prefixed)    |     |  - SSRF & Metadata IP Egress Blocker  |
|  - KMS / Envelope Key Wrap    |     |  - Provider Circuit Breakers & Retry  |
+-------------------------------+     +---------------------------------------+
```

### Stack Selection & Trade-Offs

| Responsibility | Local / MVP Runtime (Phase 1) | Production Target | Trade-Off Rationale |
| :--- | :--- | :--- | :--- |
| **Frontend** | React 19 + Vite + Tailwind CSS v4 | Next.js / React SPA + CDN | Preserves the existing working Vite + React 19 toolchain without disruptive framework rewrites while keeping strict server-side auth boundaries. |
| **Backend API** | Express 4 + TypeScript (`tsx server.ts`) | Fastify / Node.js clusters behind LB | `express` is already installed and integrates directly with `vite.middlewares` on port 3000; modular router layout permits clean migration to Fastify if throughput profiling demands it. |
| **Database** | `node:sqlite` (`DatabaseSync`, WAL, FKs) + `withTenantContext` | PostgreSQL 16+ with PgBouncer & Row-Level Security | `node:sqlite` runs zero-dependency in Node 22.23.5 with parameterized SQL and transactional locking; `db/migrations/001_initial_pg_rls.sql` provides the production PostgreSQL + RLS schema. |
| **Vault / Crypto** | Node `crypto` AES-256-GCM + KEK envelope wrap | Cloud KMS (GCP KMS / AWS KMS) + AES-256-GCM DEKs | Uses standard authenticated encryption (`aes-256-gcm`); KEK lives outside the database in `ONE_VAULT_MASTER_KEY` (ephemeral in-memory fallback only in non-prod). |
| **MCP Gateway** | Planned (Phase 4) | `@modelcontextprotocol/sdk` Streamable HTTP | Will bind every MCP session to verified `(userId, workspaceId)` and enforce server-side tool permissions. |
| **Cache / Queue** | In-process bounded rate limiter (Phase 1) | Redis + BullMQ / Cloud Tasks | Keeps Phase 1 simple; distributed Redis rate limits and idempotent job queues activate before horizontal multi-instance scaling. |

---

## 3. Request & Tool Execution Data-Flow Diagram

```
[Caller: Browser / MCP Client]
       |
       | 1. HTTPS Request (Session Cookie + X-Requested-With OR Bearer Token)
       v
[Auth Middleware (MARCO-POLIT Core)]
       |-- Invalid / Expired / Revoked --> 401 Unauthorized + Audit Log
       v
[Workspace & Membership Resolver (MARCO-POLIT Guard)]
       |-- Resolves (user_id, workspace_id, role) from DB membership ONLY
       |-- Rejects spoofed tenant_id / workspace_id not owned by membership
       v
[RBAC Policy & Entitlement Gate]
       |-- Checks role permission (e.g., vault:write, tool:execute) + Plan Quota
       |-- Denied --> 403 Forbidden + Security Alert Audit Event
       v
[Input Validation & Risk Classifier]
       |-- Validates strict JSON schema
       |-- Read-only vs. Consequential (Create/Modify/Publish/Delete)
       |-- Consequential without explicit user approval_id --> 409 Approval Required
       v
[Execution Dispatch (Phase 2-4)]
       |-- Vault unwraps DEK -> decrypts credential in memory -> calls provider
       |-- Zeroizes/discards plaintext buffer immediately after call
       |-- Sanitizes external output (untrusted data boundary)
       v
[Audit & Telemetry (MARCO-POLIT Logs)]
       |-- Records correlation_id, actor_id, workspace_id, action, status (NO SECRETS)
       v
[JSON / Stream Response to Authorized Caller]
```

---

## 4. Multi-Tenant Isolation Design

Workspaces (Personal and Organization) are the strict tenant boundary:

1. **Server-Derived Identity:** Every protected endpoint derives `userId` strictly from a server-verified session token (SHA-256 hashed in DB, never stored in `localStorage`).
2. **Database-Verified Workspace Membership:** Client headers or route params (`:workspaceId`) are treated purely as a *requested scope* and verified against `workspace_members` (`WHERE workspace_id = ? AND user_id = ? AND status = 'active'`). Non-members receive `404` or `403` without leaking resource existence.
3. **Mandatory Tenant Context Wrapper (`withTenantContext`):** All tenant-owned queries require a verified `TenantContext { userId, workspaceId, role }` object and include `AND workspace_id = ?` in every SQL predicate.
4. **PostgreSQL Row-Level Security (Production Blueprint):** `db/migrations/001_initial_pg_rls.sql` defines `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` policies bound to transaction-local `current_setting('app.current_workspace_id', true)` reset on every transaction completion so pooled connections never bleed context.
5. **Personal vs. Shared Credentials:** Credentials inside a workspace carry an explicit `scope`: `'personal'` (visible/usable only by `owner_user_id` within that workspace) or `'shared_workspace'` / `'org_managed'` (configurable only by `workspace_owner` or `org_admin`).
6. **Cross-Tenant Audit Alerting:** Any attempt to access a resource belonging to another workspace triggers a `security.cross_tenant_denied` audit entry on the attacker's authenticated user record without revealing target tenant metadata.

---

## 5. Credential Vault Design (`MARCO-POLIT Vault`)

- **Envelope Encryption:**
  - For each secret submitted over HTTPS, the server generates a fresh 256-bit Data Encryption Key (`DEK = crypto.randomBytes(32)`).
  - The secret is encrypted with `AES-256-GCM` using a fresh 96-bit nonce (`IV = crypto.randomBytes(12)`), producing `ciphertext` and a 128-bit `authTag`, bound with Additional Authenticated Data (`AAD = workspaceId:credentialId:provider`).
  - The `DEK` is wrapped using `AES-256-GCM` with the Key Encryption Key (`KEK`) derived from `process.env.ONE_VAULT_MASTER_KEY` (stored outside the database; in production, delegated to Cloud KMS).
  - Database stores: `id`, `workspace_id`, `owner_user_id`, `scope`, `provider`, `label`, `masked_hint` (last 4 characters only, e.g. `••••9a2f`), `ciphertext`, `iv`, `auth_tag`, `wrapped_dek`, `dek_iv`, `dek_auth_tag`, `key_version`, `status`, `created_at`, `rotated_at`, `revoked_at`.
- **Zero-Exposure Guarantee:**
  - Plaintext secrets are never written to `localStorage`, `sessionStorage`, React state after submission, API responses, error messages, logs, or audit records.
  - Failed decryption (corrupted tag, wrong AAD, missing KEK) fails closed with an explicit error and never falls back to plaintext.

---

## 6. Independent Subscription & Team-Seat Design (Phase 5 Blueprint)

- **No Global Plan State:** `plans` defines immutable tier templates (`free`, `plus`, `team`, `enterprise`). Each purchasing customer or organization receives an independent `billing_accounts` row and `subscriptions` row linked by unique `provider_subscription_id`.
- **Seat Allocation Integrity:** Organization subscriptions track `purchased_seats`. Assigning a seat executes inside a serialized database transaction (`BEGIN IMMEDIATE` / `SELECT ... FOR UPDATE`), enforces `UNIQUE(workspace_id, user_id)` so one user cannot occupy two seats, and rejects allocation if `allocated_seats >= purchased_seats`.
- **Webhook Idempotency & State Machine:** Incoming payment webhooks verify cryptographic signatures, insert `event_id` into `payment_webhook_events` (`UNIQUE(provider, event_id)`), reject replays, and handle out-of-order timestamps using `provider_event_created_at` monotonicity checks plus periodic provider reconciliation.

---

## 7. 100,000-Concurrent-Connection Capacity-Testing Plan (Phase 7 Blueprint)

100,000 concurrent connections cannot be validated on a single container or laptop; it requires distributed load generators (e.g., Grafana k6 Operator on Kubernetes) against an isolated staging cluster mirroring production:

- **Workload Distinction:** Separate idle authenticated SSE/WebSocket/MCP connections (100,000 open sockets, low memory per socket) from active request rates (5%, 10%, and 20% active intervals + synchronized burst spikes).
- **Staged Progression:** Stage A Smoke (10 VUs) -> Stage B Baseline (100 VUs) -> Stage C Progressive (100 -> 500 -> 1k -> 5k -> 10k -> 25k -> 50k -> 75k -> 100k) -> Stage D Stress (beyond breaking point) -> Stage E Spike -> Stage F Soak (6–24h) -> Stage G Recovery.
- **Noisy-Neighbor Tests:** Multi-tenant k6 profile where 1 large tenant blasts rate limits while 1,000 small tenants perform normal operations, verifying per-tenant fair-use quotas preserve `< 300ms` p95 for unaffected tenants.
- **Honest Reporting Rule:** Only metrics measured in a documented run will be reported; no local unit test will ever be presented as a 100,000-user capacity claim.

---

## 8. Threat Model Summary (Top Risks & Controls)

| Threat | Asset at Risk | Preventive Control | Detection & Regression Test |
| :--- | :--- | :--- | :--- |
| **Cross-Tenant IDOR / BOLA** | Workspace data, credentials, logs | Server-side DB membership check + `withTenantContext` + PG RLS | `security.cross_tenant_denied` alert; `tests/tenant-isolation.test.ts` |
| **API Key / OAuth Token Disclosure** | Customer AI & app secrets | Envelope AES-256-GCM; master key outside DB; zero plaintext API responses | Secret-leakage assertions across responses, logs, and bundles |
| **Privilege Escalation (RBAC)** | Admin actions, seat/vault control | Explicit role-permission matrix evaluated server-side on every route | `tests/auth-rbac.test.ts` testing viewer/member elevation rejection |
| **Session Theft / CSRF** | User account & workspace access | `HttpOnly; Secure; SameSite=None; Partitioned` cookie + `Origin` & `X-Requested-With` CSRF guard + rotation | Session revocation & rotation tests; brute-force rate limiter |
| **Tool Output Prompt Injection** | Unauthorized tool execution | Strict separation of AI proposal vs. backend policy + human approval gate for write actions | Phase 3/4 tool approval enforcement tests |
| **SSRF via Custom Connectors** | Internal cloud metadata / VPC | Outbound URL allowlist + DNS resolution check blocking RFC1918 & `169.254.169.254` | Phase 3 connector egress sandbox tests |
| **Billing Race / Webhook Replay** | Seats, subscription state | Serialized seat lock + `UNIQUE(provider, event_id)` + signature verification | Phase 5 concurrent checkout & replay tests |

---

## 9. Phased Implementation Plan

- **Phase 0 (Done):** Repository inspection, architecture blueprint, threat model, PostgreSQL RLS schema design.
- **Phase 1 (Implementing Now):** Auth (`scrypt`, sessions, rotation, revocation), Personal & Organization workspaces, RBAC membership & invitations, `MARCO-POLIT Vault` AES-256-GCM envelope encryption, `MARCO-POLIT Logs` audit trail, account export/deletion, responsive UI console, and automated unit + two-tenant isolation tests.
- **Phase 2:** Cloud AI provider adapter interface (`Gemini` via `@google/genai` server-side + OpenAI/Anthropic adapters), model configs, rate limits, circuit breakers.
- **Phase 3:** Connector framework + first real OAuth/API integrations (GitHub, Google Drive, Google Calendar) with explicit write-action approval gates.
- **Phase 4:** `MARCO-POLIT Gateway` (authenticated remote MCP over Streamable HTTP) + scoped tool discovery/execution.
- **Phase 5:** `MARCO-POLIT Billing` (independent subscriptions, team seats, payment checkout & webhook idempotency).
- **Phase 6 & 7:** Observability dashboards, backup/restore drills, CI secret scanning, and staged k6 load testing.

---

## 10. First Small, Testable Implementation Milestone (Phase 1)

Deliver a runnable, end-to-end verified Phase 1 core on `http://localhost:3000` containing:
1. Real user registration, login, session rotation, and revocation.
2. Personal workspace auto-provisioning + Organization workspace creation, switching, invitations, and role updates.
3. `MARCO-POLIT Vault` envelope-encrypted secret storage (personal vs. shared scope), masked display, rotation, and revocation.
4. `MARCO-POLIT Logs` tenant-scoped audit log + account export/deletion.
5. Automated `node:test` suites covering Vault crypto, RBAC enforcement, and Two-Tenant (Tenant A vs. Tenant B) isolation, plus Playwright browser verification.
