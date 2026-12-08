import type { DatabaseSync } from 'node:sqlite';
import { getAllProviderHealth } from './models';

interface TelemetrySample {
  durationMs: number;
  statusCode: number;
}

const MAX_SAMPLES = 2000;
const samples: TelemetrySample[] = [];
let totalRequests = 0;
let serverErrors = 0;
let authDenials = 0;
let rateLimitEvents = 0;

export function recordHttpMetric(statusCode: number, durationMs: number): void {
  totalRequests += 1;
  if (statusCode >= 500) serverErrors += 1;
  if (statusCode === 401 || statusCode === 403) authDenials += 1;
  if (statusCode === 429) rateLimitEvents += 1;

  samples.push({ statusCode, durationMs });
  if (samples.length > MAX_SAMPLES) {
    samples.shift();
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

export function getMonitorSnapshot(db: DatabaseSync, workspaceId: string) {
  const durations = samples.map((s) => s.durationMs).sort((a, b) => a - b);

  const execStats = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
         SUM(CASE WHEN status = 'pending_approval' THEN 1 ELSE 0 END) AS pendingApproval,
         COALESCE(AVG(duration_ms), 0) AS avgDurationMs
       FROM tool_executions WHERE workspace_id = ?`
    )
    .get(workspaceId) as {
    total: number;
    succeeded: number | null;
    failed: number | null;
    pendingApproval: number | null;
    avgDurationMs: number;
  };

  const activeMcpSessions = db
    .prepare(`SELECT COUNT(*) AS count FROM mcp_sessions WHERE workspace_id = ? AND status = 'active'`)
    .get(workspaceId) as { count: number };

  const usageByType = db
    .prepare(
      `SELECT event_type AS eventType, SUM(units) AS units
       FROM usage_events WHERE workspace_id = ?
       GROUP BY event_type`
    )
    .all(workspaceId) as Array<{ eventType: string; units: number }>;

  return {
    processTelemetry: {
      totalApiRequests: totalRequests,
      serverErrors5xx: serverErrors,
      authDenials401_403: authDenials,
      rateLimitEvents429: rateLimitEvents,
      latencyMs: {
        sampleSize: durations.length,
        p50: percentile(durations, 50),
        p95: percentile(durations, 95),
        p99: percentile(durations, 99),
      },
      uptimeSeconds: Math.floor(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    },
    providerHealth: getAllProviderHealth(),
    workspaceMetrics: {
      toolExecutions: {
        total: execStats.total ?? 0,
        succeeded: execStats.succeeded ?? 0,
        failed: execStats.failed ?? 0,
        pendingApproval: execStats.pendingApproval ?? 0,
        avgDurationMs: Math.round(execStats.avgDurationMs ?? 0),
      },
      activeMcpSessions: activeMcpSessions.count,
      usageByType,
    },
  };
}

export function buildOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'MARCO-POLIT Platform Public & Control Plane API',
      version: '1.0.0',
      description:
        'Versioned multi-tenant REST API and MCP Streamable HTTP Gateway for MARCO-POLIT.',
    },
    servers: [{ url: '/api/v1' }],
    paths: {
      '/health': { get: { summary: 'Platform health check' } },
      '/auth/register': { post: { summary: 'Create user account and personal workspace' } },
      '/auth/login': { post: { summary: 'Authenticate with email and password' } },
      '/auth/rotate': { post: { summary: 'Rotate active session token' } },
      '/workspaces': {
        get: { summary: 'List authorized workspaces' },
        post: { summary: 'Create personal or organization workspace' },
      },
      '/workspaces/{workspaceId}/vault': {
        get: { summary: 'List masked vault credential metadata' },
        post: { summary: 'Encrypt and store a new credential via AES-256-GCM' },
      },
      '/workspaces/{workspaceId}/models/complete': {
        post: { summary: 'Execute model prompt via MARCO-POLIT Router' },
      },
      '/workspaces/{workspaceId}/tools/execute': {
        post: { summary: 'Execute authorized workspace tool with approval gates' },
      },
      '/workspaces/{workspaceId}/workflows/{workflowId}/run': {
        post: { summary: 'Execute MARCO-POLIT Flow workflow with idempotency support' },
      },
      '/mcp/gateway': {
        post: { summary: 'Authenticated Streamable HTTP MCP JSON-RPC endpoint' },
        get: { summary: 'MCP SSE stream for an active scoped session' },
        delete: { summary: 'Close active MCP session' },
      },
      '/workspaces/{workspaceId}/billing/checkout': {
        post: { summary: 'Idempotent subscription checkout creation' },
      },
      '/billing/webhooks': {
        post: { summary: 'HMAC-verified idempotent billing webhook receiver' },
      },
    },
  };
}
