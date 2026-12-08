-- Rollback for 001_initial_pg_rls.sql
DROP TABLE IF EXISTS audit_logs CASCADE;
DROP TABLE IF EXISTS vault_credentials CASCADE;
DROP TABLE IF EXISTS workspace_invitations CASCADE;
DROP TABLE IF EXISTS workspace_members CASCADE;
DROP TABLE IF EXISTS workspaces CASCADE;
DROP TABLE IF EXISTS user_sessions CASCADE;
DROP TABLE IF EXISTS users CASCADE;
