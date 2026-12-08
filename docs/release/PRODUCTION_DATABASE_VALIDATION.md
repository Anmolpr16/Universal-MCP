# Production Database Deployment Validation — MARCO-POLIT Platform

**Validation Date:** December 7, 2026  
**Target Engine:** PostgreSQL 16 (Google Cloud SQL / AWS RDS Target Architecture)  
**Current Test Runtime:** Node.js SQLite (`node:sqlite`) with dual-mode PostgreSQL DDL & RLS adapter  
**Status:** VALIDATED PRE-DEPLOYMENT (Live Cloud Provisioning Pending Human Approval)

---

## 1. Migration Scripts in Sequential Execution Order

The production PostgreSQL database relies on 4 sequential forward migrations with matching rollback scripts in `db/migrations/rollback/`:

| Migration File | Target Domain | Key Objects & RLS Policies | Rollback Counterpart |
|---|---|---|---|
| `001_initial_pg_rls.sql` | Core Identity & Vault | `users`, `user_sessions`, `workspaces`, `workspace_members`, `workspace_invitations`, `vault_credentials`, `audit_logs` with `FORCE ROW LEVEL SECURITY`. | `001_rollback.sql` |
| `002_full_platform_pg_rls.sql` | Intelligence & Billing | `api_keys`, `model_configs`, `connected_apps`, `tool_permissions`, `tool_approvals`, `tool_executions`, `plans`, `billing_accounts`, `subscriptions`, `seat_allocations`, `payment_webhook_events`. | `002_rollback.sql` |
| `003_incident_emergency.sql` | Emergency Controls | `platform_operator_config`, `traffic_restrictions`, `incident_records`, user suspension columns. `REVOKE ALL FROM PUBLIC`. | `003_rollback.sql` |
| `004_complete_platform_pg_rls.sql` | Parity & Complete RLS | `workspace_policies`, `workspace_docs`, `custom_tools`, `workflow_definitions`, `workflow_executions`, `mcp_bridges`, `mcp_sessions`, `invoices`, `usage_events`, `platform_feature_flags`, `support_feedback`. | `004_rollback.sql` |

---

## 2. Database Roles, Permissions & Least-Privilege Separation

In accordance with enterprise cloud security best practices, the database topology mandates separation between three distinct PostgreSQL roles:

```sql
-- 1. Migration Admin Role (Used only by CI/CD deployment pipelines)
CREATE ROLE marco_polit_migrator WITH LOGIN PASSWORD '***' NOINHERIT;
GRANT ALL PRIVILEGES ON DATABASE marco_polit_prod TO marco_polit_migrator;

-- 2. Runtime Application Role (Used by backend connection pool)
CREATE ROLE marco_polit_app WITH LOGIN PASSWORD '***' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT CONNECT ON DATABASE marco_polit_prod TO marco_polit_app;
GRANT USAGE ON SCHEMA public TO marco_polit_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO marco_polit_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO marco_polit_app;

-- Revoke platform emergency tables from the standard application role
REVOKE ALL ON platform_operator_config, traffic_restrictions, incident_records FROM marco_polit_app;

-- 3. Dedicated Operator Role (Only used when operator executes emergency containment)
CREATE ROLE marco_polit_operator WITH LOGIN PASSWORD '***' NOINHERIT NOSUPERUSER NOBYPASSRLS;
GRANT SELECT, INSERT, UPDATE ON platform_operator_config, traffic_restrictions, incident_records TO marco_polit_operator;
```

### Verification of BYPASSRLS
- The application role `marco_polit_app` has **NOBYPASSRLS** explicitly set.
- All 28 workspace-scoped tables enforce both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`.
- `FORCE ROW LEVEL SECURITY` guarantees that even table owners cannot bypass tenant boundaries when querying tables without appropriate local settings.

---

## 3. Row-Level Security (RLS) Policy Mechanics

Every pooled connection executes queries inside `withTenantTransaction(pool, tenant, callback)` in `server/pg-adapter.ts`:
```sql
BEGIN;
SELECT set_config('app.current_user_id', $1, true);
SELECT set_config('app.current_workspace_id', $2, true);
-- Tenant queries execute here
COMMIT;
```

### Fail-Closed Behavior
Every RLS policy uses `NULLIF(current_setting('app.current_workspace_id', true), '')::uuid`.
- If an unauthenticated or pooled connection fails to set `app.current_workspace_id`, the expression evaluates to `NULL`.
- In SQL, `workspace_id = NULL` evaluates to `UNKNOWN` (false), blocking all rows.
- Cross-workspace queries where `workspace_id` does not match the session variable return zero rows.

---

## 4. Connection Pooling & Transaction Boundaries

- **Connection Pool Configuration (`server/pg-adapter.ts`):**
  - Pool size: Min 5, Max 20 connections per container instance.
  - Connection timeout: 5,000 ms.
  - Idle timeout: 30,000 ms.
- **Connection Reuse Safety:**
  - `SELECT set_config(..., true)` sets transaction-local variables that are automatically cleared when the transaction commits or rolls back (`COMMIT` / `ROLLBACK`).
  - When the client is released back to the pool (`client.release()`), no residual tenant session state leaks to subsequent requests.
- **Rollback Resilience:**
  - Injected errors or query exceptions trigger immediate `ROLLBACK`, guaranteeing zero orphaned locks or dirty reads.

---

## 5. Deployment and Rollback Runbook

### Pre-Deployment Checklist
1. Validate PostgreSQL server version >= 16.0 with `pgcrypto` extension enabled.
2. Verify SSL mode is set to `verify-full` or `require`.
3. Confirm backup snapshot is taken prior to migration execution.
4. Run schema validation check (`validateSchemaParity`).

### Forward Deployment Steps
```bash
# 1. Connect as migration admin
export DATABASE_URL="postgresql://marco_polit_migrator:***@cloudsql-host:5432/marco_polit_prod?sslmode=require"

# 2. Run sequential migrations
npx tsx scripts/apply-pg-migrations.ts

# 3. Verify applied migrations
SELECT id, filename, applied_at FROM schema_migrations ORDER BY applied_at ASC;

# 4. Verify RLS status on all tables
SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public';
```

### Rollback Procedure
If a migration step fails or post-deployment acceptance tests detect anomalies:
1. Stop backend traffic by routing to maintenance page.
2. Execute reverse rollback scripts:
   ```bash
   psql -f db/migrations/rollback/004_rollback.sql
   psql -f db/migrations/rollback/003_rollback.sql
   psql -f db/migrations/rollback/002_rollback.sql
   psql -f db/migrations/rollback/001_rollback.sql
   ```
3. Restore from pre-migration point-in-time snapshot if data mutations occurred.
4. Verify system restoration via `tests/postgres-and-kms.test.ts`.
