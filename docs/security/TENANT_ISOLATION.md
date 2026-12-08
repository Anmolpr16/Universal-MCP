# Tenant Isolation Architecture — MARCO-POLIT Platform

## 1. Multi-Layer Boundary Defense
MARCO-POLIT Platform enforces tenant isolation across three independent, defense-in-depth architectural layers:

1. **Application Middleware Layer (`server/app.ts` & `server/db.ts`):**
   - Every workspace endpoint is guarded by `enforceWorkspaceTenant` middleware.
   - Re-authenticates user identity, confirms active database membership, and checks granular RBAC permissions.
   - Cross-tenant requests immediately fail with `403 TENANT_ACCESS_DENIED`.

2. **Cryptographic Tenant Binding (`server/vault.ts`):**
   - All encrypted vault entries bind the workspace UUID to the cryptographic Additional Authenticated Data (AAD).
   - Even if an attacker obtained raw database ciphertext or a leaked database dump, ciphertext cannot be decrypted outside the originating workspace.

3. **Database Row-Level Security Layer (PostgreSQL RLS):**
   - Production PostgreSQL migrations (`db/migrations/001` through `004`) enable and force Row-Level Security on all 28 workspace-scoped tables.
   - Database connection pools execute within tenant transaction blocks via `withTenantTransaction(pool, tenant, callback)`.
   - Each transaction sets session-local variables:
     ```sql
     SET LOCAL app.current_user_id = '<user-uuid>';
     SET LOCAL app.current_workspace_id = '<workspace-uuid>';
     ```
   - RLS policies enforce `workspace_id = NULLIF(current_setting('app.current_workspace_id', true), '')::uuid`.
   - If a connection lacks a valid tenant workspace context, all tenant-scoped queries evaluate to false and return zero rows.

## 2. Table-by-Table RLS Policy Verification
The following tables are strictly isolated via PostgreSQL RLS policies:
- `workspaces`, `workspace_members`, `workspace_invitations`, `workspace_policies`
- `vault_credentials` (scoped by workspace and personal vs shared visibility)
- `api_keys`, `user_sessions`
- `model_configs`, `connected_apps`, `workspace_docs`, `custom_tools`
- `tool_permissions`, `tool_approvals`, `tool_executions`
- `workflow_definitions`, `workflow_executions`, `workflow_runs`
- `mcp_bridges`, `mcp_sessions`
- `billing_accounts`, `subscriptions`, `seat_allocations`, `invoices`
- `usage_events`, `audit_logs`, `support_feedback`
