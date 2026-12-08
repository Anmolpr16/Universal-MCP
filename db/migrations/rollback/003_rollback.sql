-- Rollback for 003_incident_emergency.sql
DROP TABLE IF EXISTS incident_records CASCADE;
DROP TABLE IF EXISTS traffic_restrictions CASCADE;
DROP TABLE IF EXISTS platform_operator_config CASCADE;
ALTER TABLE user_sessions DROP COLUMN IF EXISTS operator_verified_at;
ALTER TABLE users
  DROP COLUMN IF EXISTS is_platform_admin,
  DROP COLUMN IF EXISTS suspended_reason,
  DROP COLUMN IF EXISTS suspended_at,
  DROP COLUMN IF EXISTS status;
