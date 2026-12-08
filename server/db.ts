import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { seedDefaultFeatureFlags } from './feature-flags';
import { hasPermission, type Permission, type WorkspaceRole } from './rbac';
import { scrubAuditMetadata } from './vault';

export interface TenantContext {
  userId: string;
  workspaceId: string;
  role: WorkspaceRole;
  workspaceType: 'personal' | 'organization';
  workspaceName: string;
}

export class TenantAccessError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 403, code = 'TENANT_ACCESS_DENIED') {
    super(message);
    this.name = 'TenantAccessError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function openDatabase(dbPath?: string): DatabaseSync {
  const resolved = dbPath ?? process.env.ONE_DB_PATH ?? path.resolve(process.cwd(), 'data', 'marco-polit.db');
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }
  const db = new DatabaseSync(resolved);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  seedDefaultPlans(db);
  seedDefaultFeatureFlags(db);
  backfillWorkspaceDefaults(db);
  return db;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      age_confirmed_at TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      suspended_at TEXT,
      suspended_reason TEXT,
      is_platform_admin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      active_workspace_id TEXT,
      user_agent TEXT,
      ip_address TEXT,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      operator_verified_at TEXT,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
      last_used_at TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_api_keys_workspace ON api_keys(workspace_id, status);

    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL,
      workspace_type TEXT NOT NULL CHECK (workspace_type IN ('personal', 'organization')),
      use_case TEXT NOT NULL DEFAULT 'individual',
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_policies (
      workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      require_approval_for_writes INTEGER NOT NULL DEFAULT 1,
      allow_custom_egress INTEGER NOT NULL DEFAULT 1,
      retention_days INTEGER NOT NULL DEFAULT 90,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_members (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (
        role IN ('personal_owner', 'workspace_owner', 'org_admin', 'billing_admin', 'developer', 'member', 'viewer')
      ),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (workspace_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id, workspace_id);

    CREATE TABLE IF NOT EXISTS workspace_invitations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      invited_email TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('org_admin', 'billing_admin', 'developer', 'member', 'viewer')),
      token_hash TEXT NOT NULL UNIQUE,
      invited_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_credentials (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scope TEXT NOT NULL CHECK (scope IN ('personal', 'shared_workspace', 'org_managed')),
      provider TEXT NOT NULL,
      label TEXT NOT NULL,
      credential_type TEXT NOT NULL CHECK (credential_type IN ('ai_api_key', 'app_api_key', 'oauth_token', 'mcp_token')),
      masked_hint TEXT NOT NULL,
      ciphertext TEXT NOT NULL,
      iv TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      wrapped_dek TEXT NOT NULL,
      dek_iv TEXT NOT NULL,
      dek_auth_tag TEXT NOT NULL,
      key_version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
      created_at TEXT NOT NULL,
      rotated_at TEXT,
      revoked_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_vault_workspace ON vault_credentials(workspace_id, status);

    CREATE TABLE IF NOT EXISTS model_configs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      model_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      credential_id TEXT REFERENCES vault_credentials(id) ON DELETE SET NULL,
      endpoint_url TEXT,
      system_instruction TEXT NOT NULL DEFAULT '',
      is_default INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
      created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_model_configs_ws ON model_configs(workspace_id, status);

    CREATE TABLE IF NOT EXISTS connected_apps (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      connector_key TEXT NOT NULL,
      display_name TEXT NOT NULL,
      support_tier TEXT NOT NULL CHECK (support_tier IN ('official', 'oauth_configurable', 'community', 'experimental')),
      auth_mode TEXT NOT NULL CHECK (auth_mode IN ('vault_token', 'oauth', 'workspace_builtin', 'none')),
      credential_id TEXT REFERENCES vault_credentials(id) ON DELETE SET NULL,
      config_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'disconnected', 'error')),
      connected_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (workspace_id, connector_key)
    );

    CREATE TABLE IF NOT EXISTS custom_tools (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      http_method TEXT NOT NULL CHECK (http_method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
      endpoint_url TEXT NOT NULL,
      credential_id TEXT REFERENCES vault_credentials(id) ON DELETE SET NULL,
      input_schema_json TEXT NOT NULL,
      risk_level TEXT NOT NULL CHECK (risk_level IN ('read_only', 'consequential')),
      created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      UNIQUE (workspace_id, name)
    );

    CREATE TABLE IF NOT EXISTS tool_permissions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      tool_name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      require_approval INTEGER NOT NULL DEFAULT 0,
      updated_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      updated_at TEXT NOT NULL,
      UNIQUE (workspace_id, tool_name)
    );

    CREATE TABLE IF NOT EXISTS tool_approvals (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      requested_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tool_name TEXT NOT NULL,
      input_json TEXT NOT NULL,
      risk_level TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'executed')),
      decided_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      decided_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tool_approvals_ws ON tool_approvals(workspace_id, status);

    CREATE TABLE IF NOT EXISTS tool_executions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      correlation_id TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('console', 'intelligence', 'workflow', 'mcp_gateway')),
      tool_name TEXT NOT NULL,
      risk_level TEXT NOT NULL,
      approval_id TEXT REFERENCES tool_approvals(id) ON DELETE SET NULL,
      status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'denied', 'pending_approval')),
      duration_ms INTEGER NOT NULL DEFAULT 0,
      output_preview TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tool_exec_ws ON tool_executions(workspace_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS workspace_docs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_workspace_docs_ws ON workspace_docs(workspace_id);

    CREATE TABLE IF NOT EXISTS mcp_bridges (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      endpoint_url TEXT NOT NULL,
      credential_id TEXT REFERENCES vault_credentials(id) ON DELETE SET NULL,
      discovered_tools_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'error')),
      last_checked_at TEXT,
      created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mcp_sessions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'revoked')),
      created_at TEXT NOT NULL,
      last_activity_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_definitions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      steps_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
      created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_executions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      workflow_id TEXT NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
      triggered_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      idempotency_key TEXT,
      status TEXT NOT NULL CHECK (status IN ('completed', 'awaiting_approval', 'failed')),
      step_results_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      UNIQUE (workspace_id, idempotency_key)
    );

    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      audience TEXT NOT NULL,
      plan_type TEXT NOT NULL CHECK (plan_type IN ('individual', 'team')),
      monthly_price_cents INTEGER NOT NULL,
      included_seats INTEGER NOT NULL,
      max_tool_executions_monthly INTEGER NOT NULL,
      max_connected_apps INTEGER NOT NULL,
      max_mcp_sessions INTEGER NOT NULL,
      max_storage_mb INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS billing_accounts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      billing_email TEXT NOT NULL,
      provider_customer_id TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      billing_account_id TEXT NOT NULL REFERENCES billing_accounts(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
      plan_code TEXT NOT NULL REFERENCES plans(code),
      provider_subscription_id TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('active', 'past_due', 'grace_period', 'canceled', 'pending')),
      purchased_seats INTEGER NOT NULL DEFAULT 1,
      current_period_start TEXT NOT NULL,
      current_period_end TEXT NOT NULL,
      grace_until TEXT,
      last_event_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS seat_allocations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      allocated_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      UNIQUE (workspace_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      subscription_id TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
      idempotency_key TEXT UNIQUE,
      plan_code TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'usd',
      status TEXT NOT NULL CHECK (status IN ('paid', 'pending', 'failed', 'refunded', 'disputed')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_webhook_events (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      event_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      processed_at TEXT NOT NULL,
      UNIQUE (provider, event_id)
    );

    CREATE TABLE IF NOT EXISTS usage_events (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      event_type TEXT NOT NULL,
      units INTEGER NOT NULL DEFAULT 1,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_usage_ws_created ON usage_events(workspace_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
      actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      correlation_id TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      outcome TEXT NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_workspace_created ON audit_logs(workspace_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS platform_feature_flags (
      flag_key TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      rollout_percent INTEGER NOT NULL DEFAULT 100,
      allowed_workspaces_json TEXT NOT NULL DEFAULT '[]',
      description TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_feedback (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL CHECK (category IN ('bug', 'feature', 'integration', 'billing', 'performance', 'security', 'ux')),
      subject TEXT NOT NULL,
      message TEXT NOT NULL,
      consent_to_contact INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged')),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_support_feedback_ws ON support_feedback(workspace_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS platform_operator_config (
      id TEXT PRIMARY KEY,
      passcode_hash TEXT,
      passcode_salt TEXT,
      claimed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      claimed_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS traffic_restrictions (
      id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL CHECK (target_type IN ('ip', 'prefix')),
      target_value TEXT NOT NULL UNIQUE,
      reason TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      released_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_traffic_restrictions_active ON traffic_restrictions(active, target_type);

    CREATE TABLE IF NOT EXISTS incident_records (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('sev1_critical', 'sev2_high', 'sev3_medium', 'sev4_low')),
      title TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'contained', 'resolved')),
      summary TEXT NOT NULL,
      owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    );
  `);

  const userCols = db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'age_confirmed_at')) {
    db.exec(`ALTER TABLE users ADD COLUMN age_confirmed_at TEXT;`);
  }
  if (!userCols.some((c) => c.name === 'status')) {
    db.exec(`ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';`);
  }
  if (!userCols.some((c) => c.name === 'suspended_at')) {
    db.exec(`ALTER TABLE users ADD COLUMN suspended_at TEXT;`);
  }
  if (!userCols.some((c) => c.name === 'suspended_reason')) {
    db.exec(`ALTER TABLE users ADD COLUMN suspended_reason TEXT;`);
  }
  if (!userCols.some((c) => c.name === 'is_platform_admin')) {
    db.exec(`ALTER TABLE users ADD COLUMN is_platform_admin INTEGER NOT NULL DEFAULT 0;`);
  }

  const sessionCols = db.prepare(`PRAGMA table_info(user_sessions)`).all() as Array<{ name: string }>;
  if (!sessionCols.some((c) => c.name === 'operator_verified_at')) {
    db.exec(`ALTER TABLE user_sessions ADD COLUMN operator_verified_at TEXT;`);
  }
}

function seedDefaultPlans(db: DatabaseSync): void {
  const plans = [
    {
      id: 'plan_free',
      code: 'free',
      name: 'Free Foundation',
      audience: 'For individuals evaluating MARCO-POLIT',
      plan_type: 'individual',
      monthly_price_cents: 0,
      included_seats: 1,
      max_tool_executions_monthly: 250,
      max_connected_apps: 3,
      max_mcp_sessions: 2,
      max_storage_mb: 50,
    },
    {
      id: 'plan_plus',
      code: 'plus',
      name: 'Plus Individual',
      audience: 'For solo developers, creators & freelancers',
      plan_type: 'individual',
      monthly_price_cents: 2400,
      included_seats: 1,
      max_tool_executions_monthly: 5000,
      max_connected_apps: 15,
      max_mcp_sessions: 10,
      max_storage_mb: 1024,
    },
    {
      id: 'plan_team',
      code: 'team',
      name: 'Team Workspace',
      audience: 'For scaling engineering & product teams',
      plan_type: 'team',
      monthly_price_cents: 9900,
      included_seats: 5,
      max_tool_executions_monthly: 25000,
      max_connected_apps: 50,
      max_mcp_sessions: 50,
      max_storage_mb: 10240,
    },
    {
      id: 'plan_enterprise',
      code: 'enterprise',
      name: 'Enterprise Control',
      audience: 'For multi-department governance & compliance',
      plan_type: 'team',
      monthly_price_cents: 39900,
      included_seats: 25,
      max_tool_executions_monthly: 250000,
      max_connected_apps: 250,
      max_mcp_sessions: 250,
      max_storage_mb: 102400,
    },
  ];

  const stmt = db.prepare(
    `INSERT OR IGNORE INTO plans (
      id, code, name, audience, plan_type, monthly_price_cents, included_seats,
      max_tool_executions_monthly, max_connected_apps, max_mcp_sessions, max_storage_mb
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const p of plans) {
    stmt.run(
      p.id,
      p.code,
      p.name,
      p.audience,
      p.plan_type,
      p.monthly_price_cents,
      p.included_seats,
      p.max_tool_executions_monthly,
      p.max_connected_apps,
      p.max_mcp_sessions,
      p.max_storage_mb
    );
  }
}

export function recordAuditEvent(
  db: DatabaseSync,
  params: {
    workspaceId: string | null;
    actorUserId: string | null;
    correlationId: string;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    outcome: 'success' | 'denied' | 'failure';
    metadata?: Record<string, unknown>;
    forbiddenSecrets?: string[];
  }
): void {
  const safeMeta = scrubAuditMetadata(params.metadata ?? {}, params.forbiddenSecrets ?? []);
  db.prepare(
    `INSERT INTO audit_logs (id, workspace_id, actor_user_id, correlation_id, action, resource_type, resource_id, outcome, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.workspaceId,
    params.actorUserId,
    params.correlationId,
    params.action,
    params.resourceType,
    params.resourceId ?? null,
    params.outcome,
    JSON.stringify(safeMeta),
    new Date().toISOString()
  );
}

export function resolveTenantContext(
  db: DatabaseSync,
  params: {
    userId: string;
    workspaceId: string;
    requiredPermission?: Permission;
    correlationId: string;
  }
): TenantContext {
  const row = db
    .prepare(
      `SELECT wm.role, w.workspace_type, w.name
       FROM workspace_members wm
       JOIN workspaces w ON w.id = wm.workspace_id
       WHERE wm.workspace_id = ? AND wm.user_id = ? AND wm.status = 'active'`
    )
    .get(params.workspaceId, params.userId) as
    | { role: WorkspaceRole; workspace_type: 'personal' | 'organization'; name: string }
    | undefined;

  if (!row) {
    recordAuditEvent(db, {
      workspaceId: null,
      actorUserId: params.userId,
      correlationId: params.correlationId,
      action: 'security.cross_tenant_denied',
      resourceType: 'workspace',
      resourceId: null,
      outcome: 'denied',
      metadata: { reason: 'not_a_workspace_member' },
    });
    throw new TenantAccessError('Workspace not found or access denied', 403, 'TENANT_ACCESS_DENIED');
  }

  if (params.requiredPermission && !hasPermission(row.role, params.requiredPermission)) {
    recordAuditEvent(db, {
      workspaceId: params.workspaceId,
      actorUserId: params.userId,
      correlationId: params.correlationId,
      action: 'security.permission_denied',
      resourceType: 'permission',
      resourceId: params.requiredPermission,
      outcome: 'denied',
      metadata: { role: row.role, requiredPermission: params.requiredPermission },
    });
    throw new TenantAccessError(
      `Role '${row.role}' lacks required permission '${params.requiredPermission}'`,
      403,
      'PERMISSION_DENIED'
    );
  }

  return {
    userId: params.userId,
    workspaceId: params.workspaceId,
    role: row.role,
    workspaceType: row.workspace_type,
    workspaceName: row.name,
  };
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

export function ensureWorkspaceDefaults(
  db: DatabaseSync,
  params: {
    workspaceId: string;
    ownerUserId: string;
    ownerEmail: string;
    workspaceType: 'personal' | 'organization';
  }
): void {
  const now = new Date().toISOString();
  const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  db.prepare(
    `INSERT OR IGNORE INTO workspace_policies (workspace_id, require_approval_for_writes, allow_custom_egress, retention_days, updated_at)
     VALUES (?, 1, 1, 90, ?)`
  ).run(params.workspaceId, now);

  db.prepare(
    `INSERT OR IGNORE INTO connected_apps (
      id, workspace_id, connector_key, display_name, support_tier, auth_mode,
      config_json, status, connected_by_user_id, created_at, updated_at
    ) VALUES (?, ?, 'one_docs', 'MARCO-POLIT Workspace Knowledge', 'official', 'workspace_builtin', '{}', 'connected', ?, ?, ?)`
  ).run(crypto.randomUUID(), params.workspaceId, params.ownerUserId, now, now);

  const billingId = crypto.randomUUID();
  db.prepare(
    `INSERT OR IGNORE INTO billing_accounts (id, workspace_id, owner_user_id, billing_email, provider_customer_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    billingId,
    params.workspaceId,
    params.ownerUserId,
    params.ownerEmail,
    `cus_one_${params.workspaceId.slice(0, 12)}`,
    now
  );

  const acct = db
    .prepare(`SELECT id FROM billing_accounts WHERE workspace_id = ?`)
    .get(params.workspaceId) as { id: string };

  const subId = crypto.randomUUID();
  const insertedSub = db
    .prepare(
      `INSERT OR IGNORE INTO subscriptions (
        id, billing_account_id, workspace_id, plan_code, provider_subscription_id,
        status, purchased_seats, current_period_start, current_period_end, last_event_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'free', ?, 'active', 1, ?, ?, ?, ?, ?)`
    )
    .run(
      subId,
      acct.id,
      params.workspaceId,
      `sub_one_${params.workspaceId.slice(0, 12)}`,
      now,
      periodEnd,
      now,
      now,
      now
    );

  const actualSub = db
    .prepare(`SELECT id FROM subscriptions WHERE workspace_id = ?`)
    .get(params.workspaceId) as { id: string };

  if (insertedSub.changes > 0) {
    db.prepare(
      `INSERT OR IGNORE INTO seat_allocations (id, workspace_id, subscription_id, user_id, allocated_by_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      params.workspaceId,
      actualSub.id,
      params.ownerUserId,
      params.ownerUserId,
      now
    );
  }
}

function backfillWorkspaceDefaults(db: DatabaseSync): void {
  const rows = db
    .prepare(
      `SELECT w.id, w.owner_user_id, u.email, w.workspace_type
       FROM workspaces w
       JOIN users u ON u.id = w.owner_user_id
       LEFT JOIN subscriptions s ON s.workspace_id = w.id
       WHERE s.id IS NULL`
    )
    .all() as Array<{
    id: string;
    owner_user_id: string;
    email: string;
    workspace_type: 'personal' | 'organization';
  }>;

  for (const row of rows) {
    ensureWorkspaceDefaults(db, {
      workspaceId: row.id,
      ownerUserId: row.owner_user_id,
      ownerEmail: row.email,
      workspaceType: row.workspace_type,
    });
  }
}
