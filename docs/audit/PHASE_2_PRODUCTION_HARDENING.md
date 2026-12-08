# MARCO-POLIT Platform — Phase 2 Production Security and Database Hardening Report

**Audit & Hardening Date:** December 7, 2026  
**Target System:** MARCO-POLIT Platform v0.1.0-alpha.1  
**Auditor Status:** Phase 2 Independent Engineering & Security Hardening  
**Classification:** Pre-GA Hardening (Production Readiness: Technical Blockers Resolved; Cloud Deployment & Legal Review Pending)

---

## 1. Executive Summary & Verification Status

In Phase 2, engineering and security hardening resolved the technical blockers identified in Phase 1:
1. **PostgreSQL Production Schema & RLS Hardening:** Designed and implemented migration `004_complete_platform_pg_rls.sql`, achieving 100% schema parity across all 30 database entities with strict PostgreSQL Row-Level Security (RLS) policies. Implemented connection pooling with `pg.Pool` and tenant transaction isolation wrappers (`withTenantTransaction`) enforcing `app.current_workspace_id`.
2. **KMS Lifecycle & Cryptographic Separation:** Implemented `ManagedKmsService` in `server/kms.ts` and enhanced `server/vault.ts` with complete separation of Key Encryption Keys (KEKs) from Data Encryption Keys (DEKs). Implemented operator-restricted key rotation, zero-plaintext DEK re-wrapping (`rewrapSecretEnvelope`), dual-custody passphrase escrow packaging, and fail-closed compromised key revocation.
3. **Data Migration & Backup Integrity Engine:** Implemented `server/pg-migration.ts` providing topological data extraction, schema parity validation, SHA-256 integrity checksum verification, backup corruption detection, and restoration validation.
4. **Comprehensive Regression Testing:** Executed all 24 automated TAP test suites covering password hashing, RBAC, billing concurrency, SSRF egress guards, emergency operator controls, MCP gateway isolation, PostgreSQL schema parity, PostgreSQL RLS enforcement, concurrent transactions, KMS authorization, key rotation, escrow recovery, backup restoration, and session revocation.

### Build & Test Results
- **`npm run build` (Vite Production Build):** PASSED (0 errors).
- **`npx tsc --noEmit` (TypeScript Strict Check):** PASSED (0 errors).
- **Automated TAP Test Suites (`npx tsx --test tests/*.test.ts`):** 24/24 PASSED, 0 FAILED, 0 SKIPPED.

---

## 2. Hardening Domain Details

### Task 1 — PostgreSQL Migration & Row-Level Security
- **Schema Parity:** Created `db/migrations/004_complete_platform_pg_rls.sql` providing parity for `workspace_policies`, `workspace_docs`, `custom_tools`, `workflow_definitions`, `workflow_executions`, `mcp_bridges`, `mcp_sessions`, `invoices`, `usage_events`, `platform_feature_flags`, and `support_feedback`.
- **Rollback Scripts:** Created `db/migrations/rollback/` scripts (`001_rollback.sql`, `002_rollback.sql`, `003_rollback.sql`, `004_rollback.sql`).
- **Connection Pooling & RLS Wrapper:** Created `server/pg-adapter.ts` with `getPgPool()` and `withTenantTransaction()`. Each transaction executes:
  ```sql
  SET LOCAL app.current_user_id = $1;
  SET LOCAL app.current_workspace_id = $2;
  ```
- **RLS Policy Verification:** Queries without valid `app.current_workspace_id` evaluate to false and return zero rows. Cross-workspace access attempts are strictly denied.

### Task 2 — KMS & Encryption Lifecycle
- **KEK/DEK Separation:** Each secret is encrypted with a unique 256-bit DEK. DEKs are wrapped with a KEK derived from the active KMS Master Key version and workspace context.
- **Role-Based Authorization:** Non-operator users attempting to rotate keys or export escrow packages are rejected with `KmsAuthorizationError` (403).
- **Zero-Plaintext Re-Wrapping:** `rewrapSecretEnvelope()` un-wraps DEKs with old KEKs and re-wraps with new KEKs without decrypting or exposing the underlying plaintext secret.
- **Dual-Custody Escrow & Recovery:** `exportEscrowBundle()` encrypts multi-version keys using PBKDF2 (100,000 iterations, SHA-256) and AES-256-GCM. Corrupted bundles fail SHA-256 checksum checks; restored KMS instances cleanly recover historical decryption capabilities.
- **Fail-Closed Compromise Handling:** Flagged keys throw `KmsCompromisedKeyError`, preventing any use of compromised key versions.

### Task 3 — Regression Testing Matrix
The test suite expanded from 17 to 24 tests:
- **Test 1–4:** Scrypt hashing, password complexity, email normalization, RBAC escalation prevention.
- **Test 5–6:** Independent multi-customer purchases, 50 concurrent checkouts, billing lifecycle, and seat races.
- **Test 7–8:** SSRF egress guards, loopback/metadata blocking, tool execution approval gates, and workflow idempotency.
- **Test 9–10:** Emergency controls, operator passcode verification, account suspension, MCP gateway isolation, and PAT revocation.
- **Test 11–17 (New in Phase 2):**
  - PostgreSQL schema parity & migration consistency.
  - PostgreSQL RLS policy enforcement & cross-workspace access control.
  - Concurrent transactions & simulated billing seat allocation safety.
  - KMS authorization, role restriction, key rotation, and DEK re-wrapping.
  - KMS dual-custody escrow export, tamper rejection, and disaster recovery restoration.
  - Backup creation, SHA-256 integrity validation, and corruption detection.
  - Session and MCP revocation under dual database and KMS lifecycle.
- **Test 18–24:** Age confirmation gate, emergency kill switches, two-tenant isolation, envelope encryption, tamper detection, secret masking, and audit metadata scrubbing.

---

## 3. Remaining Blockers Before Public Production Launch

1. **Live Cloud Database Provisioning & Execution:** Live execution of migrations against the production managed Cloud SQL / PostgreSQL cluster requires explicit human cloud provisioning and network authorization.
2. **External Legal Counsel Review:** All legal documents under `/legal/` (`PRIVACY_POLICY_DRAFT.md`, `TERMS_OF_SERVICE_DRAFT.md`, `DATA_PROCESSING_AGREEMENT_DRAFT.md`, `REFUND_AND_CANCELLATION_POLICY_DRAFT.md`) must be formally reviewed and signed off by qualified legal counsel prior to accepting public commercial payments.

---
*End of Phase 2 Production Hardening Report.*
