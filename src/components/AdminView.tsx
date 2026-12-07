import { useCallback, useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { WorkspaceSummary } from '../types';
import { ModulesRoadmapView } from './ModulesRoadmapView';

interface AdminViewProps {
  activeWorkspace: WorkspaceSummary;
}

export function AdminView({ activeWorkspace }: AdminViewProps) {
  const [requireApprovalForWrites, setRequireApprovalForWrites] = useState(true);
  const [allowCustomEgress, setAllowCustomEgress] = useState(true);
  const [retentionDays, setRetentionDays] = useState(90);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const canEdit = ['personal_owner', 'workspace_owner', 'org_admin'].includes(activeWorkspace.role);

  const loadPolicy = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAdminPolicy(activeWorkspace.id);
      setRequireApprovalForWrites(res.policy.requireApprovalForWrites);
      setAllowCustomEgress(res.policy.allowCustomEgress);
      setRetentionDays(res.policy.retentionDays);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load workspace policy.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace.id]);

  useEffect(() => {
    loadPolicy();
  }, [loadPolicy]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      await api.updateAdminPolicy(activeWorkspace.id, {
        requireApprovalForWrites,
        allowCustomEgress,
        retentionDays,
      });
      setFeedback('Workspace governance policy updated and logged to ONE Logs.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save workspace policy.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-10">
      <section className="space-y-5">
        <div className="border-b border-slate-200 pb-5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Organization Administration &amp; Policy
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Configure compliance guardrails, outbound egress controls, and audit retention for{' '}
            {activeWorkspace.name}.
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

        <form
          onSubmit={handleSave}
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-5 max-w-2xl"
        >
          {loading ? (
            <p className="text-sm text-slate-500">Loading workspace policies...</p>
          ) : (
            <>
              <label className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={requireApprovalForWrites}
                  onChange={(e) => setRequireApprovalForWrites(e.target.checked)}
                  disabled={!canEdit}
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                <div>
                  <span className="block text-sm font-semibold text-slate-900">
                    Enforce Mandatory Approval for Consequential Write Tools
                  </span>
                  <span className="block text-xs text-slate-500">
                    Requires explicit human review before any tool marked consequential executes via
                    AI, Workflow, or MCP Gateway.
                  </span>
                </div>
              </label>

              <label className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={allowCustomEgress}
                  onChange={(e) => setAllowCustomEgress(e.target.checked)}
                  disabled={!canEdit}
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                <div>
                  <span className="block text-sm font-semibold text-slate-900">
                    Allow Custom HTTPS Connector Egress (ONE Studio)
                  </span>
                  <span className="block text-xs text-slate-500">
                    When disabled, developers cannot publish new custom REST endpoints outside
                    verified Marketplace connectors.
                  </span>
                </div>
              </label>

              <div>
                <label htmlFor="policy-retention" className="block text-sm font-semibold text-slate-900">
                  Audit Log Retention Window (Days)
                </label>
                <input
                  id="policy-retention"
                  type="number"
                  min={7}
                  max={3650}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value) || 90)}
                  disabled={!canEdit}
                  className="mt-1.5 w-32 min-h-[38px] rounded-lg border border-slate-300 px-3 font-mono text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={!canEdit || saving}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>{saving ? 'Saving Policy...' : 'Save Workspace Policy'}</span>
              </button>
            </>
          )}
        </form>
      </section>

      <ModulesRoadmapView />
    </div>
  );
}
