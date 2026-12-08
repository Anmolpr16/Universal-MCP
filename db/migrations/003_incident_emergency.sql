-- MARCO-POLIT Platform — PostgreSQL Incident Response & Emergency Controls Migration (003)
-- Complements 001_initial_pg_rls.sql and 002_full_platform_pg_rls.sql.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS suspended_reason TEXT,
  ADD COLUMN IF NOT EXISTS is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE user_sessions
  ADD COLUMN IF NOT EXISTS operator_verified_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS platform_operator_config (
  id TEXT PRIMARY KEY,
  passcode_hash TEXT,
  passcode_salt TEXT,
  claimed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  claimed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS traffic_restrictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type TEXT NOT NULL CHECK (target_type IN ('ip', 'prefix')),
  target_value TEXT NOT NULL UNIQUE,
  reason TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_traffic_restrictions_active ON traffic_restrictions(active, target_type);

CREATE TABLE IF NOT EXISTS incident_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('sev1_critical', 'sev2_high', 'sev3_medium', 'sev4_low')),
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'contained', 'resolved')),
  summary TEXT NOT NULL,
  owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

-- Platform-wide operator tables must NOT be writable by tenant DB roles.
REVOKE ALL ON platform_operator_config, traffic_restrictions, incident_records FROM PUBLIC;
