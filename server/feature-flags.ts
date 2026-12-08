import type { DatabaseSync } from 'node:sqlite';

export class FeatureDisabledError extends Error {
  readonly statusCode = 503;
  readonly code: string;

  constructor(message: string, code = 'FEATURE_DISABLED') {
    super(message);
    this.name = 'FeatureDisabledError';
    this.code = code;
  }
}

export interface FeatureFlagRow {
  flag_key: string;
  enabled: number;
  rollout_percent: number;
  allowed_workspaces_json: string;
  description: string;
  updated_at: string;
}

export interface FeatureFlagSummary {
  flagKey: string;
  enabled: boolean;
  rolloutPercent: number;
  activeForWorkspace: boolean;
  description: string;
  updatedAt: string;
}

const DEFAULT_FLAGS: Array<{
  flagKey: string;
  enabled: boolean;
  rolloutPercent: number;
  description: string;
}> = [
  {
    flagKey: 'feature.workflows.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'MARCO-POLIT Flow sequential workflow orchestration runner.',
  },
  {
    flagKey: 'feature.background_jobs.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'Asynchronous and workflow background job execution (pause switch).',
  },
  {
    flagKey: 'feature.mcp_gateway.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'Streamable HTTP MCP Gateway server and remote bridges.',
  },
  {
    flagKey: 'feature.custom_studio.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'MARCO-POLIT Studio custom HTTPS REST tool publishing and execution.',
  },
  {
    flagKey: 'feature.intelligence.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'MARCO-POLIT Intelligence AI model completion runtime.',
  },
  {
    flagKey: 'feature.billing_checkout.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'Subscription checkout and sandbox payment processing gate.',
  },
  {
    flagKey: 'feature.live_billing.enabled',
    enabled: false,
    rolloutPercent: 0,
    description: 'Live commercial payment processor checkout (blocked pre-GA; sandbox only).',
  },
  {
    flagKey: 'feature.maintenance_mode.enabled',
    enabled: false,
    rolloutPercent: 0,
    description: 'Emergency maintenance gate temporarily disabling write/execution mutations.',
  },
  {
    flagKey: 'connector.one_docs.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'Built-in MARCO-POLIT Workspace Knowledge connector (one_docs).',
  },
  {
    flagKey: 'connector.github.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'GitHub REST API connector.',
  },
  {
    flagKey: 'connector.http_webhook.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'SSRF-guarded HTTPS REST / Webhook Bridge connector.',
  },
  {
    flagKey: 'connector.google_drive.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'Google Drive OAuth-configurable connector.',
  },
  {
    flagKey: 'connector.google_calendar.enabled',
    enabled: true,
    rolloutPercent: 100,
    description: 'Google Calendar OAuth-configurable connector.',
  },
];

export function seedDefaultFeatureFlags(db: DatabaseSync): void {
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO platform_feature_flags (
       flag_key, enabled, rollout_percent, allowed_workspaces_json, description, updated_at
     ) VALUES (?, ?, ?, '[]', ?, ?)`
  );
  for (const flag of DEFAULT_FLAGS) {
    stmt.run(flag.flagKey, flag.enabled ? 1 : 0, flag.rolloutPercent, flag.description, now);
  }
}

function deterministicBucket(workspaceId: string, flagKey: string): number {
  let hash = 2166136261;
  const input = `${workspaceId}:${flagKey}`;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 100;
}

export function isFeatureEnabled(
  db: DatabaseSync,
  flagKey: string,
  workspaceId?: string
): boolean {
  const row = db
    .prepare(
      `SELECT flag_key, enabled, rollout_percent, allowed_workspaces_json
       FROM platform_feature_flags WHERE flag_key = ?`
    )
    .get(flagKey) as FeatureFlagRow | undefined;

  if (!row) {
    return true;
  }
  if (row.enabled !== 1) {
    return false;
  }

  if (workspaceId) {
    try {
      const allowlist = JSON.parse(row.allowed_workspaces_json) as unknown;
      if (Array.isArray(allowlist) && allowlist.includes(workspaceId)) {
        return true;
      }
    } catch {
      // Ignore malformed JSON allowlist and continue rollout check
    }
  }

  if (row.rollout_percent >= 100) return true;
  if (row.rollout_percent <= 0) return false;
  if (!workspaceId) return false;

  return deterministicBucket(workspaceId, flagKey) < row.rollout_percent;
}

export function listFeatureFlagsForWorkspace(
  db: DatabaseSync,
  workspaceId: string
): FeatureFlagSummary[] {
  const rows = db
    .prepare(
      `SELECT flag_key, enabled, rollout_percent, allowed_workspaces_json, description, updated_at
       FROM platform_feature_flags ORDER BY flag_key ASC`
    )
    .all() as unknown as FeatureFlagRow[];

  return rows.map((r) => ({
    flagKey: r.flag_key,
    enabled: r.enabled === 1,
    rolloutPercent: r.rollout_percent,
    activeForWorkspace: isFeatureEnabled(db, r.flag_key, workspaceId),
    description: r.description,
    updatedAt: r.updated_at,
  }));
}

export function setFeatureFlag(
  db: DatabaseSync,
  flagKey: string,
  patch: {
    enabled?: boolean;
    rolloutPercent?: number;
    allowedWorkspaces?: string[];
  }
): void {
  const existing = db
    .prepare(
      `SELECT flag_key, enabled, rollout_percent, allowed_workspaces_json, description
       FROM platform_feature_flags WHERE flag_key = ?`
    )
    .get(flagKey) as FeatureFlagRow | undefined;

  const now = new Date().toISOString();
  const nextEnabled =
    patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing?.enabled ?? 1;
  const nextPercent =
    patch.rolloutPercent !== undefined
      ? Math.max(0, Math.min(100, Math.floor(patch.rolloutPercent)))
      : existing?.rollout_percent ?? 100;
  const nextAllowed =
    patch.allowedWorkspaces !== undefined
      ? JSON.stringify(patch.allowedWorkspaces)
      : existing?.allowed_workspaces_json ?? '[]';

  db.prepare(
    `INSERT INTO platform_feature_flags (
       flag_key, enabled, rollout_percent, allowed_workspaces_json, description, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (flag_key) DO UPDATE SET
       enabled = excluded.enabled,
       rollout_percent = excluded.rollout_percent,
       allowed_workspaces_json = excluded.allowed_workspaces_json,
       updated_at = excluded.updated_at`
  ).run(
    flagKey,
    nextEnabled,
    nextPercent,
    nextAllowed,
    existing?.description ?? 'Platform runtime feature gate.',
    now
  );
}
