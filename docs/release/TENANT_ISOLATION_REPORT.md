# Tenant Isolation Report — MARCO-POLIT Platform

## 1. Architecture & Security Model
MARCO-POLIT Platform enforces tenant isolation across application routing, cryptographic envelope encryption, and database row-level security.

## 2. Enforcement Verification Results
- **API Middleware Verification:** Verified in `tests/tenant-isolation.test.ts`. Probing endpoints belonging to Workspace A with a session or token belonging to Workspace B returns `403 TENANT_ACCESS_DENIED`.
- **Cryptographic AAD Isolation:** Verified in `tests/postgres-and-kms.test.ts`. Encrypted vault entries bound to Workspace A fail closed when decryption is attempted with Workspace B's context.
- **PostgreSQL Row-Level Security Policies:** Migrations `001`, `002`, `003`, and `004` define RLS policies across all 28 workspace-scoped tables. Queries without valid `app.current_workspace_id` evaluate to false and return zero rows.
- **Status:** IMPLEMENTED AND VERIFIED.
