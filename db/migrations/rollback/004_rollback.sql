-- Rollback for 004_complete_platform_pg_rls.sql
DROP TABLE IF EXISTS support_feedback CASCADE;
DROP TABLE IF EXISTS feature_flags CASCADE;
DROP TABLE IF EXISTS invoices CASCADE;
DROP TABLE IF EXISTS mcp_bridges CASCADE;
DROP TABLE IF EXISTS workflow_runs CASCADE;
DROP TABLE IF EXISTS workflow_definitions CASCADE;
DROP TABLE IF EXISTS custom_tools CASCADE;
DROP TABLE IF EXISTS workspace_docs CASCADE;
DROP TABLE IF EXISTS workspace_policies CASCADE;
