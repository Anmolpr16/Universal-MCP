-- Rollback for 002_full_platform_pg_rls.sql
DROP TABLE IF EXISTS payment_webhook_events CASCADE;
DROP TABLE IF EXISTS seat_allocations CASCADE;
DROP TABLE IF EXISTS subscriptions CASCADE;
DROP TABLE IF EXISTS billing_accounts CASCADE;
DROP TABLE IF EXISTS plans CASCADE;
DROP TABLE IF EXISTS tool_executions CASCADE;
DROP TABLE IF EXISTS tool_approvals CASCADE;
DROP TABLE IF EXISTS tool_permissions CASCADE;
DROP TABLE IF EXISTS connected_apps CASCADE;
DROP TABLE IF EXISTS model_configs CASCADE;
DROP TABLE IF EXISTS api_keys CASCADE;
