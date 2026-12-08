import { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { ApiKeyItem, MonitorSnapshotPayload, WorkspaceSummary } from '../types';

interface DeveloperMonitorViewProps {
  activeWorkspace: WorkspaceSummary;
}

export function DeveloperMonitorView({ activeWorkspace }: DeveloperMonitorViewProps) {
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [monitor, setMonitor] = useState<MonitorSnapshotPayload | null>(null);
  const [openApiPaths, setOpenApiPaths] = useState<Array<{ path: string; methods: string[] }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tokenName, setTokenName] = useState('');
  const [creatingToken, setCreatingToken] = useState(false);
  const [newPlaintextToken, setNewPlaintextToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const canManageKeys = ['personal_owner', 'workspace_owner', 'org_admin', 'developer'].includes(
    activeWorkspace.role
  );
  const canReadMonitor = ['personal_owner', 'workspace_owner', 'org_admin', 'developer'].includes(
    activeWorkspace.role
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const specRes = await api.getOpenApiSpec();
      const pathsObj = (specRes.paths ?? {}) as Record<string, Record<string, unknown>>;
      setOpenApiPaths(
        Object.entries(pathsObj).map(([p, methods]) => ({
          path: p,
          methods: Object.keys(methods).map((m) => m.toUpperCase()),
        }))
      );

      if (canManageKeys) {
        const keyRes = await api.getApiKeys(activeWorkspace.id);
        setApiKeys(keyRes.apiKeys);
      }
      if (canReadMonitor) {
        const monRes = await api.getMonitor(activeWorkspace.id);
        setMonitor(monRes);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load developer telemetry.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace.id, canManageKeys, canReadMonitor]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleCreateToken(e: React.FormEvent) {
    e.preventDefault();
    if (!tokenName.trim()) return;
    setCreatingToken(true);
    setError(null);
    setNewPlaintextToken(null);
    try {
      const res = await api.createApiKey(activeWorkspace.id, {
        name: tokenName.trim(),
        scopes: ['mcp:use', 'tools:execute'],
      });
      setTokenName('');
      setNewPlaintextToken(res.plaintextToken);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create workspace access token.');
    } finally {
      setCreatingToken(false);
    }
  }

  async function handleRevokeToken(keyId: string) {
    try {
      await api.revokeApiKey(activeWorkspace.id, keyId);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to revoke API token.');
    }
  }

  async function copyToken() {
    if (!newPlaintextToken) return;
    await navigator.clipboard.writeText(newPlaintextToken);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Developer API, Tokens &amp; Monitor
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Issue workspace-scoped Personal Access Tokens for MARCO-POLIT API and MCP Gateway, inspect
          real-time latency percentiles, and monitor provider circuit breakers.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {newPlaintextToken && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-5 space-y-2">
          <p className="text-sm font-semibold text-emerald-900">
            Copy Personal Access Token Now (Shown Once Only)
          </p>
          <p className="text-xs text-emerald-800">
            MARCO-POLIT stores only the SHA-256 hash. This token is scoped exclusively to{' '}
            <strong>{activeWorkspace.name}</strong>.
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <code className="flex-1 rounded-lg border border-emerald-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 break-all">
              {newPlaintextToken}
            </code>
            <button
              type="button"
              onClick={copyToken}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copied ? 'Copied' : 'Copy Token'}</span>
            </button>
          </div>
        </div>
      )}

      {/* MARCO-POLIT Monitor Telemetry */}
      {monitor && (
        <section className="space-y-4">
          <h2 className="text-base font-semibold text-slate-900">
            MARCO-POLIT Monitor: Live Server &amp; Workspace Telemetry
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">API Requests (Process)</p>
              <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
                {monitor.processTelemetry.totalApiRequests}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                5xx: {monitor.processTelemetry.serverErrors5xx} · 401/403:{' '}
                {monitor.processTelemetry.authDenials401_403}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">API Latency (p50 / p95 / p99)</p>
              <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900">
                {monitor.processTelemetry.latencyMs.p50} / {monitor.processTelemetry.latencyMs.p95}{' '}
                / {monitor.processTelemetry.latencyMs.p99} ms
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Sample window: {monitor.processTelemetry.latencyMs.sampleSize} reqs
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">Tool Executions (Tenant)</p>
              <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
                {monitor.workspaceMetrics.toolExecutions.succeeded} /{' '}
                {monitor.workspaceMetrics.toolExecutions.total}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Avg duration: {monitor.workspaceMetrics.toolExecutions.avgDurationMs} ms
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">Process Memory &amp; Uptime</p>
              <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
                {monitor.processTelemetry.memoryMb} MB
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Uptime: {monitor.processTelemetry.uptimeSeconds}s
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-sm font-semibold text-slate-900">
              AI Provider Circuit Breakers
            </h3>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {monitor.providerHealth.map((ph) => (
                <div key={ph.provider} className="rounded-lg border border-slate-200 p-3 text-xs">
                  <p className="font-mono font-semibold text-slate-900">{ph.provider}</p>
                  <p className="mt-1 text-slate-600">
                    Circuit:{' '}
                    <span
                      className={
                        ph.circuit === 'closed'
                          ? 'font-medium text-emerald-700'
                          : 'font-medium text-red-700'
                      }
                    >
                      {ph.circuit}
                    </span>{' '}
                    · Calls: {ph.totalCalls}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Workspace Scoped Tokens */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Workspace Personal Access Tokens
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Revoking a token immediately closes any active MCP Gateway sessions using it.
            </p>
          </div>

          <form onSubmit={handleCreateToken} className="flex gap-2">
            <input
              type="text"
              required
              aria-label="Access token label"
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
              disabled={!canManageKeys || creatingToken}
              placeholder="e.g. Cursor MCP Client"
              className="flex-1 min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm"
            />
            <button
              type="submit"
              disabled={!canManageKeys || creatingToken || !tokenName.trim()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Issue Token</span>
            </button>
          </form>

          {loading ? (
            <p className="text-sm text-slate-500">Loading tokens...</p>
          ) : apiKeys.length === 0 ? (
            <p className="text-sm text-slate-500">No workspace API tokens issued yet.</p>
          ) : (
            <div className="space-y-2">
              {apiKeys.map((k) => (
                <div
                  key={k.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <KeyRound className="h-3.5 w-3.5 text-blue-600 shrink-0" aria-hidden="true" />
                      <span>{k.name}</span>
                    </p>
                    <p className="mt-0.5 font-mono text-slate-500">
                      {k.keyPrefix}… ·{' '}
                      <span
                        className={
                          k.status === 'active' ? 'text-emerald-700 font-medium' : 'text-slate-400'
                        }
                      >
                        {k.status}
                      </span>
                    </p>
                  </div>
                  {k.status === 'active' && canManageKeys && (
                    <button
                      type="button"
                      onClick={() => handleRevokeToken(k.id)}
                      aria-label={`Revoke token ${k.name}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Revoke</span>
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Versioned OpenAPI Summary */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              MARCO-POLIT API Endpoints (/api/v1)
            </h2>
            <a
              href="/api/v1/openapi.json"
              target="_blank"
              rel="noreferrer"
              className="text-xs font-medium text-blue-600 hover:underline"
            >
              OpenAPI JSON
            </a>
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
            {openApiPaths.map((p) => (
              <div key={p.path} className="py-2 flex items-center justify-between gap-2 text-xs">
                <span className="font-mono text-slate-800 truncate">{p.path}</span>
                <span className="font-mono text-slate-500 shrink-0">{p.methods.join(', ')}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
