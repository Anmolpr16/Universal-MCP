import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound, Plus, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { UserProfile, VaultCredentialMeta, WorkspaceSummary } from '../types';
import { ConfirmDialog } from './ConfirmDialog';

interface VaultViewProps {
  user: UserProfile;
  activeWorkspace: WorkspaceSummary;
  onVaultChanged: () => void;
}

const PROVIDERS = [
  'Google Gemini',
  'OpenAI',
  'Anthropic Claude',
  'GitHub',
  'Google Workspace',
  'Remote MCP Server',
  'Custom REST API',
];

export function VaultView({ user, activeWorkspace, onVaultChanged }: VaultViewProps) {
  const [credentials, setCredentials] = useState<VaultCredentialMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add credential form
  const [showAdd, setShowAdd] = useState(false);
  const [provider, setProvider] = useState('Google Gemini');
  const [label, setLabel] = useState('');
  const [credentialType, setCredentialType] = useState<
    'ai_api_key' | 'app_api_key' | 'oauth_token' | 'mcp_token'
  >('ai_api_key');
  const [scope, setScope] = useState<'personal' | 'shared_workspace' | 'org_managed'>('personal');
  const [secret, setSecret] = useState('');
  const [saving, setSaving] = useState(false);

  // Rotate secret modal
  const [rotateTarget, setRotateTarget] = useState<VaultCredentialMeta | null>(null);
  const [rotateSecret, setRotateSecret] = useState('');
  const [rotating, setRotating] = useState(false);

  // Revoke confirmation
  const [revokeTarget, setRevokeTarget] = useState<VaultCredentialMeta | null>(null);
  const [revoking, setRevoking] = useState(false);

  const canWriteShared =
    activeWorkspace.workspaceType === 'organization' &&
    ['workspace_owner', 'org_admin', 'developer'].includes(activeWorkspace.role);

  const canWritePersonal = activeWorkspace.role !== 'viewer';

  async function loadCredentials() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getVaultCredentials(activeWorkspace.id);
      setCredentials(res.credentials);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load vault credentials.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setScope('personal');
    loadCredentials();
  }, [activeWorkspace.id]);

  async function handleCreateCredential(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      const res = await api.createVaultCredential(activeWorkspace.id, {
        provider,
        label,
        credentialType,
        scope,
        secret,
      });
      setSecret('');
      setLabel('');
      setShowAdd(false);
      setNotice(
        `Encrypted "${res.credential.label}" (${res.credential.maskedHint}) with AES-256-GCM.`
      );
      await loadCredentials();
      onVaultChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to encrypt and store credential.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRotateSubmit(e: FormEvent) {
    e.preventDefault();
    if (!rotateTarget) return;
    setRotating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.rotateVaultCredential(
        activeWorkspace.id,
        rotateTarget.id,
        rotateSecret
      );
      setRotateSecret('');
      setRotateTarget(null);
      setNotice(`Rotated "${rotateTarget.label}" to key version v${res.keyVersion}.`);
      await loadCredentials();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to rotate credential.');
    } finally {
      setRotating(false);
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget) return;
    setRevoking(true);
    setError(null);
    setNotice(null);
    try {
      await api.revokeVaultCredential(activeWorkspace.id, revokeTarget.id);
      setNotice(`Revoked and destroyed encrypted material for "${revokeTarget.label}".`);
      setRevokeTarget(null);
      await loadCredentials();
      onVaultChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke credential.');
    } finally {
      setRevoking(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Credential Vault</h1>
          <p className="mt-1 text-sm text-slate-600">
            MARCO-POLIT Vault encrypts every API key and token server-side before storage. Plaintext
            secrets are never returned or logged.
          </p>
        </div>

        {canWritePersonal && (
          <button
            type="button"
            onClick={() => setShowAdd((prev) => !prev)}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{showAdd ? 'Close Form' : 'Add Credential'}</span>
          </button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {notice}
        </div>
      )}

      {showAdd && (
        <form
          onSubmit={handleCreateCredential}
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Store Encrypted Credential in {activeWorkspace.name}
              </h2>
              <p className="text-xs text-slate-500">
                Your secret is encrypted in transit and wrapped with a dedicated per-credential data
                key.
              </p>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="vault-provider" className="block text-sm font-medium text-slate-700">
                Provider / Service
              </label>
              <select
                id="vault-provider"
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className="mt-1.5 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="vault-label" className="block text-sm font-medium text-slate-700">
                Descriptive Label
              </label>
              <input
                id="vault-label"
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Production Model Routing Key"
                className="mt-1.5 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400"
              />
            </div>

            <div>
              <label htmlFor="vault-type" className="block text-sm font-medium text-slate-700">
                Credential Type
              </label>
              <select
                id="vault-type"
                value={credentialType}
                onChange={(e) =>
                  setCredentialType(
                    e.target.value as 'ai_api_key' | 'app_api_key' | 'oauth_token' | 'mcp_token'
                  )
                }
                className="mt-1.5 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="ai_api_key">AI Provider API Key</option>
                <option value="app_api_key">Application API Key</option>
                <option value="oauth_token">OAuth Token</option>
                <option value="mcp_token">Remote MCP Server Token</option>
              </select>
            </div>

            <div>
              <label htmlFor="vault-scope" className="block text-sm font-medium text-slate-700">
                Visibility Scope
              </label>
              <select
                id="vault-scope"
                value={scope}
                onChange={(e) =>
                  setScope(e.target.value as 'personal' | 'shared_workspace' | 'org_managed')
                }
                className="mt-1.5 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="personal">Personal connection (owner only)</option>
                {canWriteShared && (
                  <>
                    <option value="shared_workspace">Shared workspace connection</option>
                    <option value="org_managed">Organization-managed connection</option>
                  </>
                )}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="vault-secret" className="block text-sm font-medium text-slate-700">
              Secret / API Key Value
            </label>
            <input
              id="vault-secret"
              type="password"
              required
              minLength={4}
              autoComplete="off"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="Paste API key or token (cleared immediately upon save)"
              className="mt-1.5 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setSecret('');
                setShowAdd(false);
              }}
              className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[40px] rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
            >
              {saving ? 'Encrypting...' : 'Encrypt & Save'}
            </button>
          </div>
        </form>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        {loading ? (
          <div className="p-6 text-sm text-slate-500">Loading credential metadata...</div>
        ) : credentials.length === 0 ? (
          <div className="p-8 text-center">
            <KeyRound className="mx-auto h-8 w-8 text-slate-400" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-slate-900">
              No credentials stored in {activeWorkspace.name}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Add an AI provider key or connector token to verify envelope encryption and masked
              credential metadata.
            </p>
            {canWritePersonal && !showAdd && (
              <button
                type="button"
                onClick={() => setShowAdd(true)}
                className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 whitespace-nowrap"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Add First Credential</span>
              </button>
            )}
          </div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">Credential</th>
                <th className="px-4 py-3">Scope &amp; Owner</th>
                <th className="px-4 py-3">Masked Value</th>
                <th className="px-4 py-3">Version &amp; Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {credentials.map((cred) => {
                const isPersonalOwned = cred.scope === 'personal' && cred.ownerUserId === user.id;
                const canMutate =
                  cred.status === 'active' &&
                  (isPersonalOwned ||
                    (cred.scope !== 'personal' &&
                      ['workspace_owner', 'org_admin', 'developer'].includes(
                        activeWorkspace.role
                      )));
                const canRevoke =
                  cred.status === 'active' &&
                  (isPersonalOwned ||
                    (cred.scope !== 'personal' &&
                      ['workspace_owner', 'org_admin'].includes(activeWorkspace.role)));

                const scopeText =
                  cred.scope === 'personal'
                    ? 'Personal connection'
                    : cred.scope === 'org_managed'
                    ? 'Organization-managed connection'
                    : 'Shared workspace connection';

                return (
                  <tr key={cred.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">{cred.label}</p>
                      <p className="text-xs text-slate-500">
                        {cred.provider} ·{' '}
                        {cred.credentialType === 'ai_api_key'
                          ? 'AI API Key'
                          : cred.credentialType === 'app_api_key'
                          ? 'App API Key'
                          : cred.credentialType === 'oauth_token'
                          ? 'OAuth Token'
                          : 'MCP Token'}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-xs font-medium text-slate-700">{scopeText}</p>
                      <p className="text-xs text-slate-500">Owner: {cred.ownerName}</p>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-700">
                      {cred.maskedHint}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <span
                        className={`font-medium ${
                          cred.status === 'active' ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {cred.status === 'active' ? 'Active' : 'Revoked'}
                      </span>
                      <span className="text-slate-400"> · </span>
                      <span className="font-mono tabular-nums text-slate-600">
                        v{cred.keyVersion}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        {canMutate && (
                          <button
                            type="button"
                            onClick={() => {
                              setRotateTarget(cred);
                              setRotateSecret('');
                            }}
                            aria-label={`Rotate credential "${cred.label}"`}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Rotate</span>
                          </button>
                        )}
                        {canRevoke && (
                          <button
                            type="button"
                            onClick={() => setRevokeTarget(cred)}
                            aria-label={`Revoke credential "${cred.label}"`}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Revoke</span>
                          </button>
                        )}
                        {!canMutate && !canRevoke && (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {rotateTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rotate-modal-title"
        >
          <form
            onSubmit={handleRotateSubmit}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-lg space-y-4"
          >
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="h-5 w-5 text-blue-600" aria-hidden="true" />
              <h2 id="rotate-modal-title" className="text-lg font-semibold text-slate-900">
                Rotate "{rotateTarget.label}"
              </h2>
            </div>
            <p className="text-sm text-slate-600">
              Re-encrypting replaces the wrapped DEK and increments key version to v
              {rotateTarget.keyVersion + 1}.
            </p>
            <div>
              <label htmlFor="rotate-secret-input" className="block text-sm font-medium text-slate-700">
                New Secret Value
              </label>
              <input
                id="rotate-secret-input"
                type="password"
                required
                minLength={4}
                autoComplete="off"
                value={rotateSecret}
                onChange={(e) => setRotateSecret(e.target.value)}
                placeholder="Enter replacement secret"
                className="mt-1.5 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm text-slate-900"
              />
            </div>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setRotateSecret('');
                  setRotateTarget(null);
                }}
                className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={rotating}
                className="min-h-[40px] rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
              >
                {rotating ? 'Rotating...' : 'Rotate Secret'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke Credential"
        description={
          revokeTarget
            ? `Revoking "${revokeTarget.label}" permanently shreds its encrypted ciphertext and wrapped data key. Any future connectors referencing this credential will fail safely.`
            : ''
        }
        confirmLabel="Revoke Credential"
        busy={revoking}
        onConfirm={confirmRevoke}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
}
