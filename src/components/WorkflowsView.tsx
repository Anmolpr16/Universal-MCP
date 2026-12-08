import { useCallback, useEffect, useState } from 'react';
import { Play, Plus, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type {
  ToolDescriptor,
  WorkflowDefinitionItem,
  WorkflowRunItem,
  WorkflowStep,
  WorkspaceSummary,
} from '../types';

interface WorkflowsViewProps {
  activeWorkspace: WorkspaceSummary;
}

export function WorkflowsView({ activeWorkspace }: WorkflowsViewProps) {
  const [workflows, setWorkflows] = useState<WorkflowDefinitionItem[]>([]);
  const [runs, setRuns] = useState<WorkflowRunItem[]>([]);
  const [tools, setTools] = useState<ToolDescriptor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Create workflow form
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [step1Tool, setStep1Tool] = useState('docs.list');
  const [includeAiStep, setIncludeAiStep] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('Summarize the workspace document list: {{prev}}');
  const [saving, setSaving] = useState(false);

  // Idempotency key input
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [runningId, setRunningId] = useState<string | null>(null);

  const canManage = ['personal_owner', 'workspace_owner', 'org_admin', 'developer'].includes(
    activeWorkspace.role
  );
  const canExecute = activeWorkspace.role !== 'viewer' && activeWorkspace.role !== 'billing_admin';

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [wfRes, runRes, toolRes] = await Promise.all([
        api.getWorkflows(activeWorkspace.id),
        api.getWorkflowRuns(activeWorkspace.id),
        api.getTools(activeWorkspace.id),
      ]);
      setWorkflows(wfRes.workflows);
      setRuns(runRes.runs);
      setTools(toolRes.tools.filter((t) => t.enabled));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load workflows.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace.id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleCreateWorkflow(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);
    const steps: WorkflowStep[] = [
      {
        id: 'step-1',
        type: 'tool',
        label: `Execute ${step1Tool}`,
        toolName: step1Tool,
        input: {},
      },
    ];
    if (includeAiStep) {
      steps.push({
        id: 'step-2',
        type: 'model',
        label: 'Summarize via MARCO-POLIT Router',
        prompt: aiPrompt,
      });
    }

    try {
      await api.createWorkflow(activeWorkspace.id, {
        name: name.trim(),
        description: description.trim() || 'Tenant-scoped sequential workflow',
        steps,
      });
      setName('');
      setDescription('');
      setFeedback('Workflow saved in MARCO-POLIT Flow.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create workflow.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRun(workflowId: string) {
    setRunningId(workflowId);
    setError(null);
    setFeedback(null);
    try {
      const key = idempotencyKey.trim() || `wf-${workflowId.slice(0, 8)}-${Date.now()}`;
      const res = await api.runWorkflow(activeWorkspace.id, workflowId, key);
      setFeedback(
        res.idempotentReplay
          ? `Idempotent replay returned existing run (${res.run.status}).`
          : `Workflow run finished with status: ${res.run.status}.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Workflow run failed.');
    } finally {
      setRunningId(null);
    }
  }

  async function handleDelete(workflowId: string) {
    try {
      await api.deleteWorkflow(activeWorkspace.id, workflowId);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete workflow.');
    }
  }

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Workflows (MARCO-POLIT Flow)</h1>
        <p className="mt-1 text-sm text-slate-600">
          Orchestrate sequential tool and model steps with idempotency keys and automatic approval
          pauses on consequential operations.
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

      <div className="grid gap-6 lg:grid-cols-3">
        <section className="lg:col-span-2 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-900">Defined Workflows</h2>
              <input
                type="text"
                aria-label="Optional idempotency key for next workflow run"
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                placeholder="Optional Idempotency Key"
                className="min-h-[36px] rounded-lg border border-slate-300 px-3 font-mono text-xs"
              />
            </div>

            {loading ? (
              <p className="text-sm text-slate-500">Loading workflows...</p>
            ) : workflows.length === 0 ? (
              <p className="text-sm text-slate-600">
                No workflows defined yet. Create a sequential workflow using the builder panel.
              </p>
            ) : (
              <div className="space-y-3">
                {workflows.map((wf) => (
                  <div
                    key={wf.id}
                    className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 p-4"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">{wf.name}</p>
                      <p className="mt-0.5 text-xs text-slate-600">{wf.description}</p>
                      <p className="mt-1 font-mono text-[11px] text-slate-500">
                        {wf.steps.map((s) => `${s.label} (${s.type})`).join(' -> ')}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={!canExecute || runningId === wf.id}
                        onClick={() => handleRun(wf.id)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{runningId === wf.id ? 'Running...' : 'Run Workflow'}</span>
                      </button>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => handleDelete(wf.id)}
                          aria-label={`Delete workflow ${wf.name}`}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h2 className="text-base font-semibold text-slate-900">Execution History</h2>
            {runs.length === 0 ? (
              <p className="text-sm text-slate-500">No workflow runs recorded yet.</p>
            ) : (
              <div className="space-y-3">
                {runs.map((run) => (
                  <div key={run.id} className="border-t border-slate-100 pt-3 first:border-t-0 first:pt-0">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900">{run.workflowName}</span>
                      <span
                        className={`font-medium ${
                          run.status === 'completed'
                            ? 'text-emerald-700'
                            : run.status === 'awaiting_approval'
                            ? 'text-amber-700'
                            : 'text-red-700'
                        }`}
                      >
                        {run.status}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-slate-500">
                      Key: {run.idempotencyKey ?? 'auto'} · {new Date(run.createdAt).toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 h-fit">
          <h2 className="text-base font-semibold text-slate-900">Create Workflow</h2>
          <form onSubmit={handleCreateWorkflow} className="mt-4 space-y-3">
            <div>
              <label htmlFor="wf-name" className="block text-xs font-medium text-slate-700">
                Workflow Name
              </label>
              <input
                id="wf-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={!canManage}
                placeholder="Knowledge Digest"
                className="mt-1 w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>

            <div>
              <label htmlFor="wf-desc" className="block text-xs font-medium text-slate-700">
                Description
              </label>
              <input
                id="wf-desc"
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={!canManage}
                placeholder="Collects active workspace docs safely"
                className="mt-1 w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>

            <div>
              <label htmlFor="wf-step1" className="block text-xs font-medium text-slate-700">
                Step 1 Tool
              </label>
              <select
                id="wf-step1"
                value={step1Tool}
                onChange={(e) => setStep1Tool(e.target.value)}
                disabled={!canManage}
                className="mt-1 w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs"
              >
                {tools.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name} ({t.riskLevel})
                  </option>
                ))}
              </select>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={includeAiStep}
                onChange={(e) => setIncludeAiStep(e.target.checked)}
                disabled={!canManage}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              <span>Append Step 2 AI Summary</span>
            </label>

            {includeAiStep && (
              <textarea
                rows={2}
                aria-label="AI summarization prompt"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                className="w-full rounded-lg border border-slate-300 p-2.5 text-xs"
              />
            )}

            <button
              type="submit"
              disabled={!canManage || saving}
              className="flex w-full min-h-[40px] items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Creating...' : 'Save Workflow'}</span>
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
