import { useCallback, useEffect, useState } from 'react';
import { Play, Plus, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type {
  ModelCatalogueItem,
  ModelConfigItem,
  ModelProviderId,
  VaultCredentialMeta,
  WorkspaceSummary,
} from '../types';
import { ConfirmDialog } from './ConfirmDialog';

interface ModelsViewProps {
  activeWorkspace: WorkspaceSummary;
}

export function ModelsView({ activeWorkspace }: ModelsViewProps) {
  const [catalogue, setCatalogue] = useState<ModelCatalogueItem[]>([]);
  const [models, setModels] = useState<ModelConfigItem[]>([]);
  const [credentials, setCredentials] = useState<VaultCredentialMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Add config form
  const [provider, setProvider] = useState<ModelProviderId>('gemini');
  const [modelId, setModelId] = useState('gemini-4-hydrogen');
  const [displayName, setDisplayName] = useState('');
  const [credentialId, setCredentialId] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [systemInstruction, setSystemInstruction] = useState('');
  const [isDefault, setIsDefault] = useState(true);
  const [saving, setSaving] = useState(false);

  // Intelligence runner
  const [selectedModelConfigId, setSelectedModelConfigId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<{
    text: string;
    provider: string;
    modelId: string;
    latencyMs: number;
  } | null>(null);

  // Delete confirm
  const [deleteTarget, setDeleteTarget] = useState<ModelConfigItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const canWrite = ['personal_owner', 'workspace_owner', 'org_admin', 'developer'].includes(
    activeWorkspace.role
  );
  const canRun = activeWorkspace.role !== 'viewer' && activeWorkspace.role !== 'billing_admin';

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [catRes, modRes, vaultRes] = await Promise.all([
        api.getModelCatalogue(),
        api.getModels(activeWorkspace.id),
        api.getVaultCredentials(activeWorkspace.id),
      ]);
      setCatalogue(catRes.catalogue);
      setModels(modRes.models);
      setCredentials(
        vaultRes.credentials.filter(
          (c) => c.status === 'active' && c.credentialType === 'ai_api_key'
        )
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load AI model configurations.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace.id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  function handleProviderChange(next: ModelProviderId) {
    setProvider(next);
    const entry = catalogue.find((c) => c.provider === next);
    if (entry && entry.models.length > 0) {
      setModelId(entry.models[0]);
    }
  }

  async function handleCreateConfig(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      await api.createModelConfig(activeWorkspace.id, {
        provider,
        modelId: modelId.trim(),
        displayName: displayName.trim() || `${provider} (${modelId.trim()})`,
        credentialId: credentialId || null,
        endpointUrl: provider === 'custom_openai' ? endpointUrl.trim() : null,
        systemInstruction: systemInstruction.trim(),
        isDefault,
      });
      setDisplayName('');
      setEndpointUrl('');
      setSystemInstruction('');
      setFeedback('Model profile saved to workspace router.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create model configuration.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRunIntelligence(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim()) return;
    setRunning(true);
    setRunError(null);
    try {
      const res = await api.runIntelligence(activeWorkspace.id, {
        prompt: prompt.trim(),
        modelConfigId: selectedModelConfigId || null,
      });
      setRunResult(res.completion);
    } catch (err) {
      setRunError(err instanceof ApiError ? err.message : 'Model inference request failed.');
    } finally {
      setRunning(false);
    }
  }

  async function handleDeleteConfirm() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteModelConfig(activeWorkspace.id, deleteTarget.id);
      setDeleteTarget(null);
      setFeedback(`Removed model profile "${deleteTarget.displayName}".`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete model profile.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          AI Models &amp; MARCO-POLIT Intelligence
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Route cloud AI models for {activeWorkspace.name} using encrypted keys stored in MARCO-POLIT Vault
          or configured server credentials, with per-provider circuit breakers.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}
      {feedback && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {feedback}
        </div>
      )}

      {/* MARCO-POLIT Intelligence Console */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">MARCO-POLIT Intelligence Console</h2>
          <p className="mt-1 text-xs text-slate-500">
            Executes prompts through MARCO-POLIT Router inside the active tenant boundary. Vault secrets are
            never included in prompts or logs.
          </p>
        </div>

        <form onSubmit={handleRunIntelligence} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="intel-model-select" className="block text-xs font-medium text-slate-700">
                Routing Profile
              </label>
              <select
                id="intel-model-select"
                value={selectedModelConfigId}
                onChange={(e) => setSelectedModelConfigId(e.target.value)}
                className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                <option value="">Workspace Default (Gemini 4 Hydrogen)</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.provider} · {m.modelId})
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="intel-prompt-input" className="block text-xs font-medium text-slate-700">
                Task or Prompt
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  id="intel-prompt-input"
                  type="text"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  disabled={!canRun || running}
                  placeholder="Ask MARCO-POLIT Intelligence to draft a release checklist or analyze workspace context..."
                  className="flex-1 min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:bg-slate-50"
                />
                <button
                  type="submit"
                  disabled={!canRun || running || !prompt.trim()}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <Play className="h-4 w-4" aria-hidden="true" />
                  <span>{running ? 'Running...' : 'Run Prompt'}</span>
                </button>
              </div>
            </div>
          </div>
        </form>

        {runError && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
            {runError}
          </div>
        )}

        {runResult && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
              <span className="font-semibold text-slate-700">{runResult.provider}</span>
              <span aria-hidden="true">·</span>
              <span>{runResult.modelId}</span>
              <span aria-hidden="true">·</span>
              <span>{runResult.latencyMs} ms</span>
            </div>
            <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-800">
              {runResult.text || '(Empty response returned)'}
            </pre>
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Configured Profiles */}
        <section className="lg:col-span-2 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-base font-semibold text-slate-900">Workspace Model Profiles</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Only active AI keys inside {activeWorkspace.name} can be bound to these model profiles.
            </p>
          </div>

          {loading ? (
            <div className="p-6 text-sm text-slate-500">Loading configured models...</div>
          ) : models.length === 0 ? (
            <div className="p-6 text-sm text-slate-600">
              No custom model profiles configured yet. Workspace defaults remain available if a
              Gemini key is present, or add a profile using the form.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Profile</th>
                    <th className="px-4 py-3">Provider &amp; Model</th>
                    <th className="px-4 py-3">Vault Credential</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {models.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{m.displayName}</div>
                        <div className="text-xs text-slate-500">
                          {m.isDefault ? 'Default Route' : 'Secondary Route'} ·{' '}
                          <span className="text-emerald-700 font-medium">{m.status}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs font-mono text-slate-700">
                        <div>{m.provider}</div>
                        <div className="text-slate-500">{m.modelId}</div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {m.credentialLabel ? (
                          <span>
                            {m.credentialLabel} ({m.credentialHint})
                          </span>
                        ) : (
                          <span className="text-slate-500">Environment key (Gemini only)</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canWrite && (
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(m)}
                            aria-label={`Delete model profile ${m.displayName}`}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Remove</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Add Profile Form */}
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">Add Model Profile</h2>
          <p className="mt-1 text-xs text-slate-500">
            Bind a supported cloud AI provider to an encrypted credential in MARCO-POLIT Vault.
          </p>

          <form onSubmit={handleCreateConfig} className="mt-4 space-y-3">
            <div>
              <label htmlFor="model-provider" className="block text-xs font-medium text-slate-700">
                Provider
              </label>
              <select
                id="model-provider"
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value as ModelProviderId)}
                disabled={!canWrite}
                className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              >
                {catalogue.map((c) => (
                  <option key={c.provider} value={c.provider}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="model-id" className="block text-xs font-medium text-slate-700">
                Model ID
              </label>
              <input
                id="model-id"
                type="text"
                required
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                disabled={!canWrite}
                className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="model-display-name" className="block text-xs font-medium text-slate-700">
                Display Label
              </label>
              <input
                id="model-display-name"
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={!canWrite}
                placeholder="e.g. Primary Architecture Reviewer"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="model-cred" className="block text-xs font-medium text-slate-700">
                Vault AI Credential
              </label>
              <select
                id="model-cred"
                value={credentialId}
                onChange={(e) => setCredentialId(e.target.value)}
                disabled={!canWrite}
                className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              >
                <option value="">None (Server GEMINI_API_KEY fallback)</option>
                {credentials.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label} · {c.provider} ({c.maskedHint})
                  </option>
                ))}
              </select>
            </div>

            {provider === 'custom_openai' && (
              <div>
                <label htmlFor="model-endpoint" className="block text-xs font-medium text-slate-700">
                  HTTPS Endpoint URL
                </label>
                <input
                  id="model-endpoint"
                  type="url"
                  required
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                  placeholder="https://inference.example.com/v1/chat/completions"
                  className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900"
                />
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-slate-700 pt-1">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(e) => setIsDefault(e.target.checked)}
                disabled={!canWrite}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              <span>Set as workspace default model</span>
            </label>

            <button
              type="submit"
              disabled={!canWrite || saving}
              className="flex w-full min-h-[40px] items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Saving...' : 'Save Model Profile'}</span>
            </button>
          </form>
        </section>
      </div>

      {/* Provider Support Transparency */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">Supported Cloud AI Providers</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {catalogue.map((item) => (
            <div key={item.provider} className="border-t border-slate-200 pt-3">
              <p className="text-sm font-semibold text-slate-900">{item.label}</p>
              <p className="mt-1 text-xs font-mono text-slate-500">{item.models.join(', ')}</p>
              <p className="mt-1.5 text-xs text-slate-600">{item.notes}</p>
            </div>
          ))}
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Remove Model Configuration"
        description={`Remove "${deleteTarget?.displayName}" from ${activeWorkspace.name}? Vault keys are not deleted.`}
        confirmLabel="Remove Profile"
        danger
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDeleteConfirm}
      />
    </div>
  );
}
