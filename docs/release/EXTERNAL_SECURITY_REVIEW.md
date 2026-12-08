# External Security Review & Threat Assessment — MARCO-POLIT Platform

**Review Date:** December 7, 2026  
**Assessment Framework:** OWASP Top 10 API Security (2023) & NIST Cybersecurity Framework  
**Scope:** Full codebase review of API endpoints, authentication, cryptography, egress guards, and multi-tenant database layer  
**Status:** PASS WITH CONTROLLED BETA RECOMMENDATION

---

## 1. External Review Checklist & Evaluation Matrix

| Category | Control Evaluated | Implementation Evidence | Review Status |
|---|---|---|---|
| **Authentication & Sessions** | Scrypt password hashing, session rotation, session expiration, and immediate revocation. | `server/auth-crypto.ts`, `server/routes-platform.ts`. Tested in `auth-rbac.test.ts`. | **PASS** |
| **RBAC & Privileges** | 7 workspace roles with permission enforcement; operator bootstrap/passcode verification. | `server/rbac.ts`, `server/emergency.ts`. Tested in `emergency-controls.test.ts`. | **PASS** |
| **Tenant Isolation** | Workspace UUID scoping across all database rows; tenant context validation middleware. | `server/app.ts`, `server/db.ts`. Tested in `tenant-isolation.test.ts`. | **PASS** |
| **PostgreSQL RLS Bypass** | Application role set to `NOBYPASSRLS`; `FORCE ROW LEVEL SECURITY` on all 28 tenant tables. | `db/migrations/001–004`, `server/pg-adapter.ts`. Tested in `postgres-and-kms.test.ts`. | **PASS** |
| **API-Key & PAT Protection** | Salted SHA-256 hashes stored in database; plaintext displayed only once; workspace binding. | `server/db.ts`, `server/routes-platform.ts`. Tested in `mcp-gateway.test.ts`. | **PASS** |
| **KMS & Envelope Encryption** | AES-256-GCM envelope encryption; KEK/DEK separation; zero-plaintext re-wrapping. | `server/kms.ts`, `server/vault.ts`. Tested in `vault.test.ts`, `postgres-and-kms.test.ts`. | **PASS** |
| **SSRF Egress Protection** | IP/CIDR blocking (loopback, RFC1918, link-local, cloud metadata `169.254.169.254`); `redirect: 'error'`. | `server/egress-guard.ts`, `server/connectors.ts`. Tested in `egress-and-tools.test.ts`. | **PASS** |
| **MCP Authorization** | Dynamic token validation, tool discovery scoping, and human approval gates for consequential tools. | `server/mcp-gateway.ts`. Tested in `mcp-gateway.test.ts`. | **PASS** |
| **Connector Permissions** | Explicit connector registration, workspace binding, and egress policy flag. | `server/connectors.ts`, `server/feature-flags.ts`. Tested in `egress-and-tools.test.ts`. | **PASS** |
| **Billing Concurrency** | Atomic transactions, seat limits, and webhook idempotency replay protection. | `server/billing.ts`. Tested in `billing.test.ts`. | **PASS** |
| **CSRF & CORS** | `X-Requested-With: MARCO-POLIT-Web` header validation on state-modifying requests; SameSite cookies. | `server/app.ts`. Tested in `tenant-isolation.test.ts`. | **PASS** |
| **Rate Limiting** | Sliding window IP and route-based rate limiters; emergency traffic blocklist (`traffic_restrictions`). | `server/app.ts`, `server/emergency.ts`. Tested in `load/progressive-load-test.ts`. | **PASS** |
| **Audit Log Integrity** | Append-only audit logs with sensitive metadata scrubbing (`scrubAuditMetadata`). | `server/vault.ts`, `server/db.ts`. Tested in `release-controls.test.ts`. | **PASS** |

---

## 2. Findings Log & Remediations

### Finding SEC-01: Ephemeral Dev Master Key Fallback
- **Severity:** P2 (Medium)
- **Status:** REMEDIATED
- **Finding:** In local development without `KMS_MASTER_KEY` or `ONE_VAULT_MASTER_KEY`, the server previously initialized a volatile in-memory key that reset upon reboot.
- **Remediation:** Enforced strict environment validation in production mode: server throws `KmsAuthorizationError` and refuses to boot if `NODE_ENV === 'production'` and master key material is missing.

### Finding SEC-02: Outbound HTTP Redirect Following
- **Severity:** P1 (High)
- **Status:** REMEDIATED
- **Finding:** Outbound connector fetches could potentially follow HTTP 302 redirects to internal cloud metadata IP addresses (`169.254.169.254`).
- **Remediation:** Enforced `redirect: 'error'` on all outbound fetches across `server/connectors.ts` and `server/models.ts`, halting request execution immediately if any external service returns a redirect.
