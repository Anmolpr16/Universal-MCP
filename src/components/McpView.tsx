import { useCallback, useEffect, useState } from 'react';
import { Globe, Plus, ShieldOff, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type {
  McpBridgeItem,
  McpSessionItem,
  VaultCredentialMeta,
  WorkspaceSummary,
} from '../types';

interface McpViewProps {
  activeWorkspace: WorkspaceSummary;
}

export function McpView({ activeWorkspace }: McpViewProps) {
  const [sessions, setSessions] = useState<McpSessionItem[]>([]);
  const [bridges, setBridges] = useState<McpBridgeItem[]>([]);
  const [credentials, setCredentials] = useState<VaultCredentialMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Remote Bridge form
  const [bridgeName, setBridgeName] = useState('');
  const [bridgeUrl, setBridgeUrl] = useState('');
  const [bridgeCredId, setBridgeCredId] = useState('');
  const [connecting, setConnecting] = useState(false);

  const canManage = ['personal_owner', 'workspace_owner', 'org_admin', 'developer'].includes(
    activeWorkspace.role
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sessRes, brRes, vaultRes] = await Promise.all([
        api.getMcpSessions(activeWorkspace.id),
        api.getMcpBridges(activeWorkspace.id),
        api.getVaultCredentials(activeWorkspace.id),
      ]);
      setSessions(sessRes.sessions);
      setBridges(brRes.bridges);
      setCredentials(vaultRes.credentials.filter((c) => c.status === 'active'));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load MCP connections.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace.id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleRevokeSession(sessionId: string) {
    setError(null);
    try {
      await api.revokeMcpSession(activeWorkspace.id, sessionId);
      setFeedback('Revoked MCP Gateway session.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to revoke MCP session.');
    }
  }

  async function handleCreateBridge(e: React.FormEvent) {
    e.preventDefault();
    setConnecting(true);
    setError(null);
    setFeedback(null);
    try {
      await api.createMcpBridge(activeWorkspace.id, {
        name: bridgeName.trim(),
        endpointUrl: bridgeUrl.trim(),
        credentialId: bridgeCredId || null,
      });
      setBridgeName('');
      setBridgeUrl('');
      setFeedback('Connected remote MCP server and indexed discovered tools.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to connect remote MCP server.');
    } finally {
      setConnecting(false);
    }
  }

  async function handleDeleteBridge(bridgeId: string) {
    try {
      await api.deleteMcpBridge(activeWorkspace.id, bridgeId);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to remove remote MCP bridge.');
    }
  }

  const gatewayUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/v1/mcp/gateway`
      : '/api/v1/mcp/gateway';

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          MCP Connections (Gateway &amp; Bridge)
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Expose authorized tools for {activeWorkspace.name} via the Streamable HTTP MARCO-POLIT Gateway, or
          bridge compatible external HTTPS MCP servers.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {feedback && (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {feedback}
        </div>
      )}

      {/* MARCO-POLIT Gateway Details */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">MARCO-POLIT Gateway (Remote MCP Server)</h2>
          <p className="mt-1 text-xs text-slate-500">
            External AI clients authenticate using a workspace-scoped Personal Access Token created
            in Developer Settings. Consequential writes return a pending approval requirement instead
            of executing automatically.
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
          <p className="text-xs font-medium text-slate-700">Streamable HTTP Endpoint</p>
          <p className="font-mono text-xs text-slate-900 break-all">{gatewayUrl}</p>
          <pre className="mt-2 overflow-x-auto rounded bg-slate-900 p-3 font-mono text-xs text-slate-100">
{`{
  "mcpServers": {
    "one-workspace": {
      "type": "streamable-http",
      "url": "${gatewayUrl}",
      "headers": {
        "Authorization": "Bearer <ONE_WORKSPACE_PAT>"
      }
    }
  }
}`}
          </pre>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Active MCP Sessions */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Active &amp; Recent MCP Sessions</h2>
          {loading ? (
            <p className="text-sm text-slate-500">Loading MCP sessions...</p>
          ) : sessions.length === 0 ? (
            <p className="text-sm text-slate-600">
              No external MCP client sessions recorded yet for {activeWorkspace.name}.
            </p>
          ) : (
            <div className="space-y-3">
              {sessions.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">{s.clientName}</p>
                    <p className="text-xs text-slate-500">
                      {s.userName} ·{' '}
                      <span
                        className={
                          s.status === 'active' ? 'font-medium text-emerald-700' : 'text-slate-500'
                        }
                      >
                        {s.status}
                      </span>{' '}
                      · {new Date(s.lastActivityAt).toLocaleString()}
                    </p>
                  </div>
                  {s.status === 'active' && canManage && (
                    <button
                      type="button"
                      onClick={() => handleRevokeSession(s.id)}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
                    >
                      <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Revoke</span>
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* MARCO-POLIT Bridge (External MCP Client) */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              MARCO-POLIT Bridge (Connect External MCP Server)
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Discovers tools from compatible HTTPS remote MCP endpoints with SSRF egress validation.
            </p>
          </div>

          <form onSubmit={handleCreateBridge} className="space-y-3">
            <input
              type="text"
              required
              aria-label="Remote MCP bridge name"
              value={bridgeName}
              onChange={(e) => setBridgeName(e.target.value)}
              disabled={!canManage}
              placeholder="e.g. Linear Engineering MCP"
              className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm"
            />
            <input
              type="url"
              required
              aria-label="Remote MCP endpoint HTTPS URL"
              value={bridgeUrl}
              onChange={(e) => setBridgeUrl(e.target.value)}
              disabled={!canManage}
              placeholder="https://mcp.example.com/mcp"
              className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 font-mono text-xs"
            />
            <select
              aria-label="Optional Vault MCP bearer token"
              value={bridgeCredId}
              onChange={(e) => setBridgeCredId(e.target.value)}
              disabled={!canManage}
              className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
            >
              <option value="">No Bearer Auth</option>
              {credentials.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label} ({c.maskedHint})
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={!canManage || connecting}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{connecting ? 'Probing Remote MCP...' : 'Connect & Discover Tools'}</span>
            </button>
          </form>

          {bridges.length > 0 && (
            <div className="border-t border-slate-200 pt-3 space-y-2">
              {bridges.map((b) => (
                <div key={b.id} className="flex items-start justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <Globe className="h-3.5 w-3.5 text-blue-600 shrink-0" aria-hidden="true" />
                      <span>{b.name}</span>
                    </p>
                    <p className="font-mono text-slate-500 break-all">{b.endpointUrl}</p>
                    <p className="text-slate-600">
                      Discovered tools: {b.discoveredTools.length}
                    </p>
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => handleDeleteBridge(b.id)}
                      aria-label={`Remove MCP bridge ${b.name}`}
                      className="rounded p-1 text-slate-400 hover:text-red-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
