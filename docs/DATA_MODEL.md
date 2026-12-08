# MARCO-POLIT Platform Data Model & Isolation Blueprint

## 1. Dual-Target Storage Architecture

| Environment | Engine | Tenant Enforcement | Migration / Schema |
| :--- | :--- | :--- | :--- |
| Local / Sandbox Preview | Node `node:sqlite` (WAL, `foreign_keys=ON`) | Application `resolveTenantContext` + SQL `WHERE workspace_id = ?` on all queries | `server/db.ts` |
| Production Cloud Target | PostgreSQL 16+ | Dual defense: Application `enforceWorkspaceTenant` **plus** PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY`) | `db/migrations/001_initial_pg_rls.sql`, `db/migrations/002_full_platform_pg_rls.sql` |

## 2. Core Entities & Boundaries

- **Identity & Sessions**: `users`, `user_sessions` (opaque SHA-256 hashed tokens, `active_workspace_id`), `api_keys` (workspace-scoped `one_pat_*` tokens stored as SHA-256 hashes with scopes).
- **Tenants & Authorization**: `workspaces` (`personal` | `organization`), `workspace_members` (7-role RBAC), `workspace_invitations` (email-bound SHA-256 hashed invite tokens), `workspace_policies` (`require_approval_for_writes`, `allow_custom_egress`, `retention_days`).
- **MARCO-POLIT Vault**: `vault_credentials` storing ciphertext, IV, auth tag, wrapped DEK, DEK IV, DEK auth tag, `key_version`, and `scope` (`personal` | `shared_workspace` | `org_managed`). DEKs are bound via Additional Authenticated Data (`workspaceId:credentialId:provider`).
- **AI & Connectors**: `model_configs`, `connected_apps`, `custom_tools`, `tool_permissions`, `tool_approvals`, `tool_executions`, `workspace_docs`.
- **MCP & Workflows**: `mcp_sessions`, `mcp_bridges`, `workflow_definitions`, `workflow_executions` (enforces `UNIQUE(workspace_id, idempotency_key)`).
- **MARCO-POLIT Billing**: `plans`, `billing_accounts`, `subscriptions` (`active` | `past_due` | `grace_period` | `canceled` | `pending`), `seat_allocations` (`UNIQUE(workspace_id, user_id)`), `invoices` (`idempotency_key`), `payment_webhook_events` (`UNIQUE(provider, event_id)`).
- **Observability & Compliance**: `usage_events`, `audit_logs` (correlation ID + `scrubAuditMetadata`).

## 3. Backup & Restore Verification Strategy

1. **SQLite Local Snapshots**: Use SQLite online backup (`VACUUM INTO 'backup.db'`) rather than raw file copy while WAL writes are active.
2. **PostgreSQL Production**: Automated daily logical snapshots + Point-in-Time Recovery (WAL archiving) encrypted with KMS keys separate from the MARCO-POLIT Vault KEK root.
3. **Key Separation**: Restoring a database backup without the deployment's `ONE_MASTER_KEY` cannot decrypt `vault_credentials` ciphertexts.
