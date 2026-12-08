import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { recordAuditEvent, resolveTenantContext, withTransaction } from './db';
import { validateOutboundUrl } from './egress-guard';
import { FeatureDisabledError, isFeatureEnabled } from './feature-flags';
import { hasPermission } from './rbac';
import { decryptSecret } from './vault';

export type SupportTier = 'official' | 'oauth_configurable' | 'community' | 'experimental' | 'unavailable';
export type RiskLevel = 'read_only' | 'consequential';

export type VerificationStatus =
  | 'Official Verified'
  | 'OAuth Configurable'
  | 'Unverified Community Spec'
  | 'Experimental Unreviewed'
  | 'Disabled / Unavailable';

export interface ConnectorDefinition {
  connectorKey: string;
  name: string;
  category: string;
  supportTier: SupportTier;
  publisher: string;
  version: string;
  verificationStatus: VerificationStatus;
  requiredSubscription: 'Free+' | 'Plus+' | 'N/A';
  permissionsSummary: string;
  knownLimitations: string;
  lastReviewedAt: string;
  supportContact: string;
  authMode: 'workspace_builtin' | 'vault_token' | 'oauth' | 'none';
  description: string;
  tools: Array<{
    name: string;
    description: string;
    riskLevel: RiskLevel;
  }>;
}

export const CONNECTOR_MARKETPLACE: ConnectorDefinition[] = [
  {
    connectorKey: 'one_docs',
    name: 'MARCO-POLIT Workspace Knowledge',
    category: 'Documents & Writing',
    supportTier: 'official',
    publisher: 'MARCO-POLIT Platform Core',
    version: '1.0.0',
    verificationStatus: 'Official Verified',
    requiredSubscription: 'Free+',
    permissionsSummary: 'Scoped read/write/delete inside active workspace documents only.',
    knownLimitations: 'Plain UTF-8 text up to 32 KB per document; no binary attachments yet.',
    lastReviewedAt: '2026-12-07',
    supportContact: 'Platform Support (configured at GA)',
    authMode: 'workspace_builtin',
    description:
      'Tenant-isolated workspace notes and engineering documents stored inside MARCO-POLIT.',
    tools: [
      { name: 'docs.list', description: 'List documents in active workspace', riskLevel: 'read_only' },
      { name: 'docs.read', description: 'Read a document by ID', riskLevel: 'read_only' },
      { name: 'docs.write', description: 'Create or update a workspace document', riskLevel: 'consequential' },
      { name: 'docs.delete', description: 'Delete a workspace document', riskLevel: 'consequential' },
    ],
  },
  {
    connectorKey: 'github',
    name: 'GitHub REST API',
    category: 'Software Development',
    supportTier: 'official',
    publisher: 'MARCO-POLIT Platform Core',
    version: '1.0.0',
    verificationStatus: 'Official Verified',
    requiredSubscription: 'Free+',
    permissionsSummary: 'Uses your Vault-encrypted GitHub PAT; issue creation requires approval.',
    knownLimitations: 'Supports repo listing, issue listing, and issue creation; PR diffs not bundled.',
    lastReviewedAt: '2026-12-07',
    supportContact: 'Platform Support (configured at GA)',
    authMode: 'vault_token',
    description:
      'Live GitHub repositories and issues via your Vault-encrypted Personal Access Token.',
    tools: [
      { name: 'github.list_repos', description: 'List authenticated user repositories', riskLevel: 'read_only' },
      { name: 'github.list_issues', description: 'List issues for owner/repo', riskLevel: 'read_only' },
      { name: 'github.create_issue', description: 'Create a new issue on GitHub', riskLevel: 'consequential' },
    ],
  },
  {
    connectorKey: 'http_webhook',
    name: 'HTTPS REST / Webhook Bridge',
    category: 'APIs & Webhooks',
    supportTier: 'official',
    publisher: 'MARCO-POLIT Platform Core',
    version: '1.0.0',
    verificationStatus: 'Official Verified',
    requiredSubscription: 'Free+',
    permissionsSummary: 'HTTPS-only public egress; blocks private IPs, metadata endpoints, and redirects.',
    knownLimitations: '64 KB response cap; 15s synchronous execution timeout.',
    lastReviewedAt: '2026-12-07',
    supportContact: 'Platform Support (configured at GA)',
    authMode: 'vault_token',
    description:
      'SSRF-guarded outbound HTTPS requests with optional Vault Bearer token injection.',
    tools: [
      { name: 'http.get_json', description: 'Perform an SSRF-guarded HTTPS GET request', riskLevel: 'read_only' },
      { name: 'http.post_json', description: 'Send an HTTPS POST JSON payload', riskLevel: 'consequential' },
    ],
  },
  {
    connectorKey: 'google_drive',
    name: 'Google Drive',
    category: 'Documents & Files',
    supportTier: 'oauth_configurable',
    publisher: 'MARCO-POLIT Platform Core',
    version: '0.9.0-beta',
    verificationStatus: 'OAuth Configurable',
    requiredSubscription: 'Free+',
    permissionsSummary: 'Read-only Drive v3 metadata listing using user-supplied Vault OAuth access token.',
    knownLimitations: 'Automated browser OAuth refresh flow is pending; expired tokens must be re-attached.',
    lastReviewedAt: '2026-12-07',
    supportContact: 'Platform Support (configured at GA)',
    authMode: 'oauth',
    description:
      'Lists Google Drive files when a valid Workspace OAuth access token is attached in Vault.',
    tools: [
      { name: 'gdrive.list_files', description: 'List files from Google Drive v3 API', riskLevel: 'read_only' },
    ],
  },
  {
    connectorKey: 'google_calendar',
    name: 'Google Calendar',
    category: 'Productivity & Scheduling',
    supportTier: 'oauth_configurable',
    publisher: 'MARCO-POLIT Platform Core',
    version: '0.9.0-beta',
    verificationStatus: 'OAuth Configurable',
    requiredSubscription: 'Free+',
    permissionsSummary: 'Read-only upcoming events listing using user-supplied Vault OAuth access token.',
    knownLimitations: 'Automated browser OAuth refresh flow is pending; event creation not bundled.',
    lastReviewedAt: '2026-12-07',
    supportContact: 'Platform Support (configured at GA)',
    authMode: 'oauth',
    description:
      'Reads upcoming calendar events when a valid Workspace OAuth token is attached in Vault.',
    tools: [
      { name: 'gcal.list_events', description: 'List upcoming events from Google Calendar', riskLevel: 'read_only' },
    ],
  },
  {
    connectorKey: 'slack_community',
    name: 'Slack Workspace (Community Spec)',
    category: 'Communication',
    supportTier: 'community',
    publisher: 'Community Manifest',
    version: '0.1.0-spec',
    verificationStatus: 'Unverified Community Spec',
    requiredSubscription: 'Plus+',
    permissionsSummary: 'Not bundled natively; requires explicit Custom Connector Studio setup.',
    knownLimitations: 'Not security-reviewed for one-click install; register only approved endpoints.',
    lastReviewedAt: 'Unreviewed',
    supportContact: 'Community / Workspace Admin',
    authMode: 'oauth',
    description: 'Community OpenAPI connector manifest; attach via Custom Connector Studio.',
    tools: [],
  },
  {
    connectorKey: 'figma_experimental',
    name: 'Figma Design Files (Experimental)',
    category: 'Design & UI/UX',
    supportTier: 'experimental',
    publisher: 'MARCO-POLIT Labs (Experimental)',
    version: '0.1.0-exp',
    verificationStatus: 'Experimental Unreviewed',
    requiredSubscription: 'Plus+',
    permissionsSummary: 'Not bundled natively; read-only REST usage via Custom Connector Studio.',
    knownLimitations: 'Experimental schema only; no official connector review or SLA.',
    lastReviewedAt: 'Unreviewed',
    supportContact: 'Experimental (No SLA)',
    authMode: 'vault_token',
    description: 'Experimental read-only design token inspection via Custom Connector Studio.',
    tools: [],
  },
  {
    connectorKey: 'desktop_rpa',
    name: 'Unrestricted Local Desktop GUI Control',
    category: 'Desktop Automation',
    supportTier: 'unavailable',
    publisher: 'Blocked Policy',
    version: '0.0.0',
    verificationStatus: 'Disabled / Unavailable',
    requiredSubscription: 'N/A',
    permissionsSummary: 'Zero access — permanently blocked in cloud multi-tenant environment.',
    knownLimitations: 'Cannot run local OS mouse/keyboard automation inside multi-tenant cloud runtime.',
    lastReviewedAt: '2026-12-07',
    supportContact: 'N/A',
    authMode: 'none',
    description:
      'Unavailable in cloud multi-tenant runtime to preserve sandbox containment.',
    tools: [],
  },
];

export interface ToolDescriptor {
  name: string;
  connectorKey: string;
  description: string;
  riskLevel: RiskLevel;
  enabled: boolean;
  requireApproval: boolean;
  inputSchema: Record<string, unknown>;
  isCustom?: boolean;
}

const TOOL_SCHEMAS: Record<string, z.ZodTypeAny> = {
  'docs.list': z.object({ query: z.string().max(120).optional() }),
  'docs.read': z.object({ docId: z.string().min(1).max(80) }),
  'docs.write': z.object({
    docId: z.string().min(1).max(80).optional(),
    title: z.string().min(1).max(160),
    content: z.string().min(1).max(32000),
  }),
  'docs.delete': z.object({ docId: z.string().min(1).max(80) }),
  'github.list_repos': z.object({ perPage: z.number().int().min(1).max(50).optional() }),
  'github.list_issues': z.object({
    owner: z.string().min(1).max(100),
    repo: z.string().min(1).max(100),
  }),
  'github.create_issue': z.object({
    owner: z.string().min(1).max(100),
    repo: z.string().min(1).max(100),
    title: z.string().min(1).max(200),
    body: z.string().max(4000).optional(),
  }),
  'http.get_json': z.object({ url: z.string().url().max(1024) }),
  'http.post_json': z.object({
    url: z.string().url().max(1024),
    payload: z.record(z.string(), z.unknown()),
  }),
  'gdrive.list_files': z.object({ pageSize: z.number().int().min(1).max(25).optional() }),
  'gcal.list_events': z.object({ maxResults: z.number().int().min(1).max(25).optional() }),
};

const TOOL_JSON_SCHEMAS: Record<string, Record<string, unknown>> = {
  'docs.list': {
    type: 'object',
    properties: { query: { type: 'string', description: 'Optional title filter' } },
  },
  'docs.read': {
    type: 'object',
    required: ['docId'],
    properties: { docId: { type: 'string', description: 'Workspace document ID' } },
  },
  'docs.write': {
    type: 'object',
    required: ['title', 'content'],
    properties: {
      docId: { type: 'string' },
      title: { type: 'string' },
      content: { type: 'string' },
    },
  },
  'docs.delete': {
    type: 'object',
    required: ['docId'],
    properties: { docId: { type: 'string' } },
  },
  'github.list_repos': {
    type: 'object',
    properties: { perPage: { type: 'integer', minimum: 1, maximum: 50 } },
  },
  'github.list_issues': {
    type: 'object',
    required: ['owner', 'repo'],
    properties: { owner: { type: 'string' }, repo: { type: 'string' } },
  },
  'github.create_issue': {
    type: 'object',
    required: ['owner', 'repo', 'title'],
    properties: {
      owner: { type: 'string' },
      repo: { type: 'string' },
      title: { type: 'string' },
      body: { type: 'string' },
    },
  },
  'http.get_json': {
    type: 'object',
    required: ['url'],
    properties: { url: { type: 'string', format: 'uri' } },
  },
  'http.post_json': {
    type: 'object',
    required: ['url', 'payload'],
    properties: { url: { type: 'string', format: 'uri' }, payload: { type: 'object' } },
  },
  'gdrive.list_files': {
    type: 'object',
    properties: { pageSize: { type: 'integer', minimum: 1, maximum: 25 } },
  },
  'gcal.list_events': {
    type: 'object',
    properties: { maxResults: { type: 'integer', minimum: 1, maximum: 25 } },
  },
};

export function getAuthorizedWorkspaceTools(
  db: DatabaseSync,
  workspaceId: string
): ToolDescriptor[] {
  const connected = db
    .prepare(
      `SELECT connector_key, status FROM connected_apps WHERE workspace_id = ? AND status = 'connected'`
    )
    .all(workspaceId) as Array<{ connector_key: string; status: string }>;
  const connectedKeys = new Set(connected.map((c) => c.connector_key));

  const permRows = db
    .prepare(
      `SELECT tool_name, enabled, require_approval FROM tool_permissions WHERE workspace_id = ?`
    )
    .all(workspaceId) as Array<{ tool_name: string; enabled: number; require_approval: number }>;
  const permMap = new Map(permRows.map((p) => [p.tool_name, p]));

  const tools: ToolDescriptor[] = [];

  for (const connector of CONNECTOR_MARKETPLACE) {
    if (!connectedKeys.has(connector.connectorKey)) continue;
    for (const t of connector.tools) {
      const perm = permMap.get(t.name);
      tools.push({
        name: t.name,
        connectorKey: connector.connectorKey,
        description: t.description,
        riskLevel: t.riskLevel,
        enabled: perm ? perm.enabled === 1 : true,
        requireApproval: perm
          ? perm.require_approval === 1
          : t.riskLevel === 'consequential',
        inputSchema: TOOL_JSON_SCHEMAS[t.name] ?? { type: 'object', properties: {} },
      });
    }
  }

  const customRows = db
    .prepare(
      `SELECT name, description, input_schema_json, risk_level FROM custom_tools WHERE workspace_id = ?`
    )
    .all(workspaceId) as Array<{
    name: string;
    description: string;
    input_schema_json: string;
    risk_level: RiskLevel;
  }>;

  for (const c of customRows) {
    const perm = permMap.get(c.name);
    tools.push({
      name: c.name,
      connectorKey: 'custom_studio',
      description: c.description,
      riskLevel: c.risk_level,
      enabled: perm ? perm.enabled === 1 : true,
      requireApproval: perm ? perm.require_approval === 1 : c.risk_level === 'consequential',
      inputSchema: (() => {
        try {
          return JSON.parse(c.input_schema_json) as Record<string, unknown>;
        } catch {
          return { type: 'object', properties: {} };
        }
      })(),
      isCustom: true,
    });
  }

  return tools;
}

function decryptConnectedCredential(
  db: DatabaseSync,
  params: { workspaceId: string; userId: string; credentialId: string | null }
): string | null {
  if (!params.credentialId) return null;
  const row = db
    .prepare(
      `SELECT id, workspace_id, owner_user_id, scope, provider, status,
              ciphertext, iv, auth_tag, wrapped_dek, dek_iv, dek_auth_tag, key_version
       FROM vault_credentials WHERE id = ? AND workspace_id = ?`
    )
    .get(params.credentialId, params.workspaceId) as
    | {
        id: string;
        workspace_id: string;
        owner_user_id: string;
        scope: string;
        provider: string;
        status: string;
        ciphertext: string;
        iv: string;
        auth_tag: string;
        wrapped_dek: string;
        dek_iv: string;
        dek_auth_tag: string;
        key_version: number;
      }
    | undefined;

  if (!row || row.status !== 'active') {
    throw new Error('Connector credential is missing or revoked.');
  }
  if (row.scope === 'personal' && row.owner_user_id !== params.userId) {
    throw new Error('Credential is personal to another workspace member.');
  }
  return decryptSecret(
    {
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.auth_tag,
      wrappedDek: row.wrapped_dek,
      dekIv: row.dek_iv,
      dekAuthTag: row.dek_auth_tag,
      keyVersion: row.key_version,
    },
    { workspaceId: row.workspace_id, credentialId: row.id, provider: row.provider }
  );
}

function sanitizeOutput(raw: unknown): unknown {
  const str = typeof raw === 'string' ? raw : JSON.stringify(raw);
  const maxBytes = 65_536;
  const trimmed = str.length > maxBytes ? `${str.slice(0, maxBytes)}...[TRUNCATED]` : str;
  if (typeof raw === 'string') return trimmed;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

export async function executeWorkspaceTool(
  db: DatabaseSync,
  params: {
    userId: string;
    workspaceId: string;
    toolName: string;
    input: Record<string, unknown>;
    source: 'console' | 'intelligence' | 'workflow' | 'mcp_gateway';
    correlationId: string;
    approvedByApprovalId?: string;
    allowHttpLocalTest?: boolean;
  }
): Promise<
  | {
      status: 'pending_approval';
      approvalId: string;
      toolName: string;
      riskLevel: RiskLevel;
    }
  | {
      status: 'succeeded';
      executionId: string;
      toolName: string;
      output: unknown;
      durationMs: number;
    }
> {
  const started = Date.now();
  // 1-4. Authenticate & verify DB membership & RBAC
  const ctx = resolveTenantContext(db, {
    userId: params.userId,
    workspaceId: params.workspaceId,
    requiredPermission: 'tools:execute',
    correlationId: params.correlationId,
  });

  // 5. Check subscription & monthly execution quota
  const subRow = db
    .prepare(
      `SELECT s.status, p.max_tool_executions_monthly AS maxExec
       FROM subscriptions s
       JOIN plans p ON p.code = s.plan_code
       WHERE s.workspace_id = ?`
    )
    .get(ctx.workspaceId) as { status: string; maxExec: number } | undefined;

  if (subRow && subRow.status === 'canceled') {
    throw new Error('Workspace subscription is canceled. Reactivate or switch to Free plan.');
  }

  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const usedCount = db
    .prepare(
      `SELECT COALESCE(SUM(units), 0) AS total FROM usage_events
       WHERE workspace_id = ? AND event_type = 'tool_execution' AND created_at >= ?`
    )
    .get(ctx.workspaceId, monthStart.toISOString()) as { total: number };

  if (subRow && usedCount.total >= subRow.maxExec) {
    throw new Error(`Monthly tool execution quota (${subRow.maxExec}) reached for current plan.`);
  }

  // 6. Verify tool exists, is connected, and enabled in workspace
  const tools = getAuthorizedWorkspaceTools(db, ctx.workspaceId);
  const tool = tools.find((t) => t.name === params.toolName);
  if (!tool) {
    throw new Error(`Tool '${params.toolName}' is not connected in this workspace.`);
  }
  if (!tool.enabled) {
    recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.userId,
      correlationId: params.correlationId,
      action: 'tool.execution_denied_disabled',
      resourceType: 'tool',
      resourceId: tool.name,
      outcome: 'denied',
    });
    throw new Error(`Tool '${tool.name}' is disabled by workspace permissions.`);
  }

  const featureKey = tool.isCustom
    ? 'feature.custom_studio.enabled'
    : `connector.${tool.connectorKey}.enabled`;
  if (!isFeatureEnabled(db, featureKey, ctx.workspaceId)) {
    recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.userId,
      correlationId: params.correlationId,
      action: 'tool.execution_denied_kill_switch',
      resourceType: 'connector',
      resourceId: tool.connectorKey,
      outcome: 'denied',
      metadata: { featureKey, toolName: tool.name },
    });
    throw new FeatureDisabledError(
      `Connector '${tool.connectorKey}' is currently disabled by platform safety controls.`,
      'CONNECTOR_DISABLED'
    );
  }

  // 8. Validate input against strict schema
  let validatedInput: Record<string, unknown> = params.input ?? {};
  if (TOOL_SCHEMAS[tool.name]) {
    const parsed = TOOL_SCHEMAS[tool.name].safeParse(validatedInput);
    if (!parsed.success) {
      throw new Error(`Invalid tool input: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
    }
    validatedInput = parsed.data as Record<string, unknown>;
  }

  // 9-10. Risk level & policy approval gate
  const policy = db
    .prepare(`SELECT require_approval_for_writes FROM workspace_policies WHERE workspace_id = ?`)
    .get(ctx.workspaceId) as { require_approval_for_writes: number } | undefined;

  const needsApproval =
    tool.requireApproval ||
    (tool.riskLevel === 'consequential' && (policy?.require_approval_for_writes ?? 1) === 1);

  if (needsApproval) {
    if (!params.approvedByApprovalId) {
      const approvalId = crypto.randomUUID();
      const now = new Date().toISOString();
      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO tool_approvals (id, workspace_id, requested_by_user_id, tool_name, input_json, risk_level, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
        ).run(
          approvalId,
          ctx.workspaceId,
          ctx.userId,
          tool.name,
          JSON.stringify(validatedInput),
          tool.riskLevel,
          now
        );

        db.prepare(
          `INSERT INTO tool_executions (id, workspace_id, actor_user_id, correlation_id, source, tool_name, risk_level, approval_id, status, duration_ms, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', 0, ?)`
        ).run(
          crypto.randomUUID(),
          ctx.workspaceId,
          ctx.userId,
          params.correlationId,
          params.source,
          tool.name,
          tool.riskLevel,
          approvalId,
          now
        );

        recordAuditEvent(db, {
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
          correlationId: params.correlationId,
          action: 'tool.approval_requested',
          resourceType: 'tool_approval',
          resourceId: approvalId,
          outcome: 'success',
          metadata: { toolName: tool.name, riskLevel: tool.riskLevel, source: params.source },
        });
      });

      return {
        status: 'pending_approval',
        approvalId,
        toolName: tool.name,
        riskLevel: tool.riskLevel,
      };
    }

    const approval = db
      .prepare(
        `SELECT id, status, tool_name FROM tool_approvals WHERE id = ? AND workspace_id = ?`
      )
      .get(params.approvedByApprovalId, ctx.workspaceId) as
      | { id: string; status: string; tool_name: string }
      | undefined;

    if (!approval || approval.status !== 'approved' || approval.tool_name !== tool.name) {
      throw new Error('Valid pre-approved approval record is required for this consequential tool.');
    }
    if (!hasPermission(ctx.role, 'tools:approve')) {
      throw new Error('Role lacks approval execution authority.');
    }
  }

  // 7 & 11-12. Retrieve matching credential (in-memory only) and execute
  let secretValue: string | null = null;
  let output: unknown;

  try {
    if (!tool.isCustom && tool.connectorKey !== 'one_docs') {
      const appRow = db
        .prepare(
          `SELECT credential_id FROM connected_apps WHERE workspace_id = ? AND connector_key = ?`
        )
        .get(ctx.workspaceId, tool.connectorKey) as { credential_id: string | null } | undefined;
      secretValue = decryptConnectedCredential(db, {
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        credentialId: appRow?.credential_id ?? null,
      });
    }

    if (tool.name === 'docs.list') {
      const q = typeof validatedInput.query === 'string' ? validatedInput.query.trim() : '';
      const rows = q
        ? db
            .prepare(
              `SELECT id, title, updated_at AS updatedAt FROM workspace_docs
               WHERE workspace_id = ? AND LOWER(title) LIKE ? ORDER BY updated_at DESC LIMIT 50`
            )
            .all(ctx.workspaceId, `%${q.toLowerCase()}%`)
        : db
            .prepare(
              `SELECT id, title, updated_at AS updatedAt FROM workspace_docs
               WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 50`
            )
            .all(ctx.workspaceId);
      output = { documents: rows };
    } else if (tool.name === 'docs.read') {
      const doc = db
        .prepare(
          `SELECT id, title, content, created_at AS createdAt, updated_at AS updatedAt
           FROM workspace_docs WHERE id = ? AND workspace_id = ?`
        )
        .get(String(validatedInput.docId), ctx.workspaceId);
      if (!doc) throw new Error('Document not found in active workspace.');
      output = { document: doc };
    } else if (tool.name === 'docs.write') {
      const now = new Date().toISOString();
      const docId =
        typeof validatedInput.docId === 'string' ? validatedInput.docId : crypto.randomUUID();
      const existing = db
        .prepare(`SELECT id FROM workspace_docs WHERE id = ? AND workspace_id = ?`)
        .get(docId, ctx.workspaceId);
      if (existing) {
        db.prepare(
          `UPDATE workspace_docs SET title = ?, content = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`
        ).run(String(validatedInput.title), String(validatedInput.content), now, docId, ctx.workspaceId);
      } else {
        db.prepare(
          `INSERT INTO workspace_docs (id, workspace_id, title, content, created_by_user_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          docId,
          ctx.workspaceId,
          String(validatedInput.title),
          String(validatedInput.content),
          ctx.userId,
          now,
          now
        );
      }
      output = { saved: true, docId, title: validatedInput.title };
    } else if (tool.name === 'docs.delete') {
      const res = db
        .prepare(`DELETE FROM workspace_docs WHERE id = ? AND workspace_id = ?`)
        .run(String(validatedInput.docId), ctx.workspaceId);
      if (res.changes === 0) throw new Error('Document not found in active workspace.');
      output = { deleted: true, docId: validatedInput.docId };
    } else if (tool.name.startsWith('github.')) {
      if (!secretValue) throw new Error('GitHub integration requires a Vault credential.');
      const headers = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${secretValue}`,
        'User-Agent': 'marco-polit-platform',
      };
      if (tool.name === 'github.list_repos') {
        const perPage = Number(validatedInput.perPage ?? 10);
        const res = await fetch(`https://api.github.com/user/repos?per_page=${perPage}&sort=updated`, {
          headers,
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`GitHub API responded ${res.status}`);
        const repos = (await res.json()) as Array<{ full_name: string; private: boolean; html_url: string }>;
        output = {
          repositories: repos.map((r) => ({
            fullName: r.full_name,
            private: r.private,
            url: r.html_url,
          })),
        };
      } else if (tool.name === 'github.list_issues') {
        const owner = encodeURIComponent(String(validatedInput.owner));
        const repo = encodeURIComponent(String(validatedInput.repo));
        const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/issues?per_page=15`, {
          headers,
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`GitHub API responded ${res.status}`);
        const issues = (await res.json()) as Array<{ number: number; title: string; state: string }>;
        output = {
          issues: issues.map((i) => ({ number: i.number, title: i.title, state: i.state })),
        };
      } else if (tool.name === 'github.create_issue') {
        const owner = encodeURIComponent(String(validatedInput.owner));
        const repo = encodeURIComponent(String(validatedInput.repo));
        const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/issues`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: String(validatedInput.title),
            body: typeof validatedInput.body === 'string' ? validatedInput.body : undefined,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`GitHub API responded ${res.status}`);
        const created = (await res.json()) as { number: number; html_url: string };
        output = { number: created.number, url: created.html_url };
      }
    } else if (tool.name === 'http.get_json' || tool.name === 'http.post_json') {
      const targetUrl = await validateOutboundUrl(String(validatedInput.url), {
        allowHttpLocalTest: params.allowHttpLocalTest,
      });
      const reqHeaders: Record<string, string> = {
        Accept: 'application/json',
        'User-Agent': 'MARCO-POLIT-Connector-Runtime',
      };
      if (secretValue) {
        reqHeaders.Authorization = `Bearer ${secretValue}`;
      }
      const res = await fetch(targetUrl.toString(), {
        method: tool.name === 'http.post_json' ? 'POST' : 'GET',
        headers:
          tool.name === 'http.post_json'
            ? { ...reqHeaders, 'Content-Type': 'application/json' }
            : reqHeaders,
        body:
          tool.name === 'http.post_json'
            ? JSON.stringify(validatedInput.payload ?? {})
            : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      output = { status: res.status, body: text.slice(0, 16384) };
    } else if (tool.name === 'gdrive.list_files') {
      if (!secretValue) throw new Error('Google Drive requires an OAuth token in MARCO-POLIT Vault.');
      const pageSize = Number(validatedInput.pageSize ?? 10);
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files?pageSize=${pageSize}&fields=files(id,name,mimeType)`,
        {
          headers: { Authorization: `Bearer ${secretValue}` },
          signal: AbortSignal.timeout(15_000),
        }
      );
      if (!res.ok) throw new Error(`Google Drive API responded ${res.status}`);
      output = await res.json();
    } else if (tool.name === 'gcal.list_events') {
      if (!secretValue) throw new Error('Google Calendar requires an OAuth token in MARCO-POLIT Vault.');
      const maxResults = Number(validatedInput.maxResults ?? 10);
      const timeMin = encodeURIComponent(new Date().toISOString());
      const res = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=${maxResults}&timeMin=${timeMin}&singleEvents=true`,
        {
          headers: { Authorization: `Bearer ${secretValue}` },
          signal: AbortSignal.timeout(15_000),
        }
      );
      if (!res.ok) throw new Error(`Google Calendar API responded ${res.status}`);
      output = await res.json();
    } else if (tool.isCustom) {
      const custom = db
        .prepare(
          `SELECT http_method, endpoint_url, credential_id FROM custom_tools WHERE workspace_id = ? AND name = ?`
        )
        .get(ctx.workspaceId, tool.name) as
        | { http_method: string; endpoint_url: string; credential_id: string | null }
        | undefined;
      if (!custom) throw new Error('Custom tool definition missing.');
      secretValue = decryptConnectedCredential(db, {
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        credentialId: custom.credential_id,
      });
      const targetUrl = await validateOutboundUrl(custom.endpoint_url, {
        allowHttpLocalTest: params.allowHttpLocalTest,
      });
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      };
      if (secretValue) headers.Authorization = `Bearer ${secretValue}`;
      const res = await fetch(targetUrl.toString(), {
        method: custom.http_method,
        headers,
        body: custom.http_method === 'GET' ? undefined : JSON.stringify(validatedInput),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      output = { status: res.status, body: text.slice(0, 16384) };
    } else {
      throw new Error(`No handler registered for tool '${tool.name}'.`);
    }

    const sanitized = sanitizeOutput(output);
    const durationMs = Date.now() - started;
    const executionId = crypto.randomUUID();
    const now = new Date().toISOString();

    withTransaction(db, () => {
      if (params.approvedByApprovalId) {
        db.prepare(`UPDATE tool_approvals SET status = 'executed' WHERE id = ? AND workspace_id = ?`).run(
          params.approvedByApprovalId,
          ctx.workspaceId
        );
      }
      db.prepare(
        `INSERT INTO tool_executions (id, workspace_id, actor_user_id, correlation_id, source, tool_name, risk_level, approval_id, status, duration_ms, output_preview, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'succeeded', ?, ?, ?)`
      ).run(
        executionId,
        ctx.workspaceId,
        ctx.userId,
        params.correlationId,
        params.source,
        tool.name,
        tool.riskLevel,
        params.approvedByApprovalId ?? null,
        durationMs,
        JSON.stringify(sanitized).slice(0, 500),
        now
      );

      db.prepare(
        `INSERT INTO usage_events (id, workspace_id, user_id, event_type, units, metadata_json, created_at)
         VALUES (?, ?, ?, 'tool_execution', 1, ?, ?)`
      ).run(
        crypto.randomUUID(),
        ctx.workspaceId,
        ctx.userId,
        JSON.stringify({ toolName: tool.name, source: params.source }),
        now
      );

      recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        correlationId: params.correlationId,
        action: 'tool.executed',
        resourceType: 'tool_execution',
        resourceId: executionId,
        outcome: 'success',
        metadata: { toolName: tool.name, source: params.source, durationMs },
        forbiddenSecrets: secretValue ? [secretValue] : [],
      });
    });

    return {
      status: 'succeeded',
      executionId,
      toolName: tool.name,
      output: sanitized,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - started;
    const msg = err instanceof Error ? err.message : 'Tool execution error';
    db.prepare(
      `INSERT INTO tool_executions (id, workspace_id, actor_user_id, correlation_id, source, tool_name, risk_level, approval_id, status, duration_ms, error_message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'failed', ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      ctx.workspaceId,
      ctx.userId,
      params.correlationId,
      params.source,
      tool.name,
      tool.riskLevel,
      params.approvedByApprovalId ?? null,
      durationMs,
      msg.slice(0, 300),
      new Date().toISOString()
    );
    throw err;
  } finally {
    secretValue = null;
  }
}
