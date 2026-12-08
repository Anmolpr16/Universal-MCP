import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Play, Plus, Trash2, XCircle } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type {
  CustomToolItem,
  RiskLevel,
  ToolApprovalItem,
  ToolDescriptor,
  ToolExecutionItem,
  VaultCredentialMeta,
  WorkspaceSummary,
} from '../types';

interface ToolsViewProps {
  activeWorkspace: WorkspaceSummary;
}

export function ToolsView({ activeWorkspace }: ToolsViewProps) {
  const [tools, setTools] = useState<ToolDescriptor[]>([]);
  const [approvals, setApprovals] = useState<ToolApprovalItem[]>([]);
  const [executions, setExecutions] = useState<ToolExecutionItem[]>([]);
  const [customTools, setCustomTools] = useState<CustomToolItem[]>([]);
  const [credentials, setCredentials] = useState<VaultCredentialMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Interactive test runner
  const [selectedToolName, setSelectedToolName] = useState('docs.list');
  const [toolInputJson, setToolInputJson] = useState('{}');
  const [executing, setExecuting] = useState(false);
  const [lastOutput, setLastOutput] = useState<string | null>(null);

  // Custom Studio form
  const [customName, setCustomName] = useState('');
  const [customDesc, setCustomDesc] = useState('');
  const [customMethod, setCustomMethod] = useState('GET');
  const [customUrl, setCustomUrl] = useState('');
  const [customRisk, setCustomRisk] = useState<RiskLevel>('read_only');
  const [customCredId, setCustomCredId] = useState('');
  const [creatingCustom, setCreatingCustom] = useState(false);

  const canManage = ['personal_owner', 'workspace_owner', 'org_admin', 'developer'].includes(
    activeWorkspace.role
  );
  const canExecute = activeWorkspace.role !== 'viewer' && activeWorkspace.role !== 'billing_admin';
  const canApprove = ['personal_owner', 'workspace_owner', 'org_admin', 'developer'].includes(
    activeWorkspace.role
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [toolsRes, customRes, vaultRes] = await Promise.all([
        api.getTools(activeWorkspace.id),
        api.getCustomTools(activeWorkspace.id),
        api.getVaultCredentials(activeWorkspace.id),
      ]);
      setTools(toolsRes.tools);
      setCustomTools(customRes.customTools);
      setCredentials(vaultRes.credentials.filter((c) => c.status === 'active'));

      if (canExecute) {
        const [appRes, execRes] = await Promise.all([
          api.getApprovals(activeWorkspace.id),
          api.getExecutions(activeWorkspace.id),
        ]);
        setApprovals(appRes.approvals);
        setExecutions(execRes.executions);
      } else {
        setApprovals([]);
        setExecutions([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load workspace tool catalogue.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace.id, canExecute]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleToggleTool(tool: ToolDescriptor, field: 'enabled' | 'requireApproval') {
    setError(null);
    try {
      await api.updateToolPermissions(activeWorkspace.id, tool.name, {
        enabled: field === 'enabled' ? !tool.enabled : tool.enabled,
        requireApproval: field === 'requireApproval' ? !tool.requireApproval : tool.requireApproval,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update tool permissions.');
    }
  }

  async function handleExecuteTool(e: React.FormEvent) {
    e.preventDefault();
    setExecuting(true);
    setError(null);
    setFeedback(null);
    setLastOutput(null);
    try {
      const parsed = JSON.parse(toolInputJson || '{}') as Record<string, unknown>;
      const res = await api.executeTool(activeWorkspace.id, {
        toolName: selectedToolName,
        input: parsed,
      });
      if (res.status === 'pending_approval') {
        setFeedback(
          `Consequential tool '${res.toolName}' paused for explicit approval (Approval ID: ${res.approvalId}).`
        );
      } else {
        setFeedback(`Executed '${res.toolName}' in ${res.durationMs} ms.`);
        setLastOutput(JSON.stringify(res.output, null, 2));
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tool execution failed.');
    } finally {
      setExecuting(false);
    }
  }

  async function handleApprovalDecision(approvalId: string, decision: 'approve' | 'reject') {
    setError(null);
    setFeedback(null);
    try {
      const res = await api.decideApproval(activeWorkspace.id, approvalId, decision);
      setFeedback(
        decision === 'approve'
          ? `Approval granted and tool execution completed.`
          : `Approval request rejected.`
      );
      if (res.execution) {
        setLastOutput(JSON.stringify(res.execution, null, 2));
      }
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to process approval decision.');
    }
  }

  async function handleCreateCustomTool(e: React.FormEvent) {
    e.preventDefault();
    setCreatingCustom(true);
    setError(null);
    try {
      await api.createCustomTool(activeWorkspace.id, {
        name: customName.trim(),
        description: customDesc.trim(),
        httpMethod: customMethod,
        endpointUrl: customUrl.trim(),
        riskLevel: customRisk,
        credentialId: customCredId || null,
      });
      setCustomName('');
      setCustomDesc('');
      setCustomUrl('');
      setFeedback('Custom connector tool registered in MARCO-POLIT Studio.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to register custom tool.');
    } finally {
      setCreatingCustom(false);
    }
  }

  async function handleDeleteCustomTool(id: string) {
    try {
      await api.deleteCustomTool(activeWorkspace.id, id);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete custom tool.');
    }
  }

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Tool Catalogue, Approvals &amp; Studio
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Inspect authorized tools, enforce human approval gates on consequential writes, run tool
          actions, or publish SSRF-guarded custom HTTP tools via MARCO-POLIT Studio.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-sm ${
            feedback.includes('paused for explicit approval')
              ? 'border-amber-200 bg-amber-50 text-amber-900'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}
        >
          {feedback}
        </div>
      )}

      {/* Pending Approvals Queue */}
      {pendingApprovals.length > 0 && (
        <section className="rounded-xl border border-amber-300 bg-amber-50/60 p-5 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">
            Pending Human Approvals ({pendingApprovals.length})
          </h2>
          <div className="space-y-2">
            {pendingApprovals.map((app) => (
              <div
                key={app.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-amber-200 bg-white p-4"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">
                    <span className="font-mono">{app.toolName}</span> · Requested by{' '}
                    {app.requestedByName}
                  </p>
                  <p className="mt-1 font-mono text-xs text-slate-600 break-all">
                    Input: {JSON.stringify(app.input)}
                  </p>
                </div>
                {canApprove && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleApprovalDecision(app.id, 'approve')}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Approve &amp; Execute</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApprovalDecision(app.id, 'reject')}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
                    >
                      <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Reject</span>
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Interactive Tool Runner */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Execute Authorized Tool</h2>
        <form onSubmit={handleExecuteTool} className="grid gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="tool-runner-select" className="block text-xs font-medium text-slate-700">
              Tool
            </label>
            <select
              id="tool-runner-select"
              value={selectedToolName}
              onChange={(e) => {
                const nextName = e.target.value;
                setSelectedToolName(nextName);
                if (nextName === 'docs.write') {
                  setToolInputJson(
                    JSON.stringify(
                      { title: 'Architecture Note', content: 'Verified workspace note.' },
                      null,
                      2
                    )
                  );
                } else {
                  setToolInputJson('{}');
                }
              }}
              className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
            >
              {tools.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} ({t.riskLevel === 'consequential' ? 'Requires Approval' : 'Read-Only'})
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <label htmlFor="tool-runner-json" className="block text-xs font-medium text-slate-700">
              JSON Input Arguments
            </label>
            <div className="mt-1 flex gap-2">
              <input
                id="tool-runner-json"
                type="text"
                value={toolInputJson}
                onChange={(e) => setToolInputJson(e.target.value)}
                className="flex-1 min-h-[40px] rounded-lg border border-slate-300 px-3 font-mono text-xs"
              />
              <button
                type="submit"
                disabled={!canExecute || executing || tools.length === 0}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
              >
                <Play className="h-4 w-4" aria-hidden="true" />
                <span>{executing ? 'Running...' : 'Run Tool'}</span>
              </button>
            </div>
          </div>
        </form>

        {lastOutput && (
          <pre className="max-h-60 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs text-slate-800">
            {lastOutput}
          </pre>
        )}
      </section>

      {/* Authorized Tool Catalogue Table */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Workspace Tool Permissions</h2>
        </div>
        {loading ? (
          <div className="p-6 text-sm text-slate-500">Loading tool permissions...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Tool Name</th>
                  <th className="px-4 py-3">Connector &amp; Risk</th>
                  <th className="px-4 py-3">Enabled</th>
                  <th className="px-4 py-3">Approval Gate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {tools.map((t) => (
                  <tr key={t.name} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <p className="font-mono text-xs font-semibold text-slate-900">{t.name}</p>
                      <p className="text-xs text-slate-500">{t.description}</p>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <span className="font-mono text-slate-700">{t.connectorKey}</span>
                      <span aria-hidden="true"> · </span>
                      <span
                        className={
                          t.riskLevel === 'consequential'
                            ? 'font-medium text-amber-700'
                            : 'text-emerald-700 font-medium'
                        }
                      >
                        {t.riskLevel === 'consequential' ? 'Consequential Write' : 'Read-Only'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={!canManage}
                        onClick={() => handleToggleTool(t, 'enabled')}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                          t.enabled
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-slate-200 bg-slate-100 text-slate-600'
                        }`}
                      >
                        {t.enabled ? 'Enabled' : 'Disabled'}
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={!canManage}
                        onClick={() => handleToggleTool(t, 'requireApproval')}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                          t.requireApproval
                            ? 'border-amber-200 bg-amber-50 text-amber-800'
                            : 'border-slate-200 bg-white text-slate-600'
                        }`}
                      >
                        {t.requireApproval ? 'Approval Required' : 'Direct Execution'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* MARCO-POLIT Studio + Recent Executions */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">MARCO-POLIT Studio: Custom REST Tool</h2>
            <p className="mt-1 text-xs text-slate-500">
              All custom URLs must pass HTTPS + private/metadata IP SSRF egress validation.
            </p>
          </div>
          <form onSubmit={handleCreateCustomTool} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="text"
                required
                aria-label="Custom tool name"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                disabled={!canManage}
                placeholder="crm.lookup_account"
                className="min-h-[38px] rounded-lg border border-slate-300 px-3 font-mono text-xs"
              />
              <select
                aria-label="HTTP method"
                value={customMethod}
                onChange={(e) => setCustomMethod(e.target.value)}
                disabled={!canManage}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
              >
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
              </select>
            </div>
            <input
              type="url"
              required
              aria-label="Custom endpoint HTTPS URL"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              disabled={!canManage}
              placeholder="https://api.example.com/v1/accounts"
              className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
            />
            <input
              type="text"
              required
              aria-label="Custom tool description"
              value={customDesc}
              onChange={(e) => setCustomDesc(e.target.value)}
              disabled={!canManage}
              placeholder="Look up account record via HTTPS API"
              className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <select
                aria-label="Risk classification"
                value={customRisk}
                onChange={(e) => setCustomRisk(e.target.value as RiskLevel)}
                disabled={!canManage}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
              >
                <option value="read_only">Read-Only</option>
                <option value="consequential">Consequential Write</option>
              </select>
              <select
                aria-label="Optional Vault credential"
                value={customCredId}
                onChange={(e) => setCustomCredId(e.target.value)}
                disabled={!canManage}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
              >
                <option value="">No Bearer Token</option>
                {credentials.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label} ({c.maskedHint})
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              disabled={!canManage || creatingCustom}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{creatingCustom ? 'Validating Egress...' : 'Publish Custom Tool'}</span>
            </button>
          </form>

          {customTools.length > 0 && (
            <div className="border-t border-slate-200 pt-3 space-y-2">
              {customTools.map((ct) => (
                <div key={ct.id} className="flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-mono font-semibold text-slate-900">{ct.name}</span>
                    <span className="text-slate-400"> · </span>
                    <span className="font-mono text-slate-500">
                      {ct.httpMethod} {ct.endpointUrl}
                    </span>
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => handleDeleteCustomTool(ct.id)}
                      aria-label={`Delete custom tool ${ct.name}`}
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

        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Recent Tool Executions</h2>
          {executions.length === 0 ? (
            <p className="text-sm text-slate-500">No tool executions recorded yet.</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {executions.slice(0, 12).map((ex) => (
                <div key={ex.id} className="border-t border-slate-100 pt-2 first:border-t-0 first:pt-0">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono font-semibold text-slate-900">{ex.toolName}</span>
                    <span
                      className={`font-medium ${
                        ex.status === 'succeeded'
                          ? 'text-emerald-700'
                          : ex.status === 'pending_approval'
                          ? 'text-amber-700'
                          : 'text-red-700'
                      }`}
                    >
                      {ex.status} · {ex.durationMs} ms
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    Source: {ex.source} · {new Date(ex.createdAt).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
