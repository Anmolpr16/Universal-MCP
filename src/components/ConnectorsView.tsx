import { useCallback, useEffect, useState } from 'react';
import { FilePlus2, Link2, Trash2, Unplug } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type {
  MarketplaceItem,
  VaultCredentialMeta,
  WorkspaceDoc,
  WorkspaceSummary,
} from '../types';
import { ConfirmDialog } from './ConfirmDialog';

interface ConnectorsViewProps {
  activeWorkspace: WorkspaceSummary;
}

const TIER_LABELS: Record<MarketplaceItem['supportTier'], { label: string; cls: string }> = {
  official: { label: 'Official Support', cls: 'text-emerald-700' },
  oauth_configurable: { label: 'OAuth Configurable', cls: 'text-blue-700' },
  community: { label: 'Community Spec', cls: 'text-amber-700' },
  experimental: { label: 'Experimental', cls: 'text-amber-700' },
  unavailable: { label: 'Unavailable in Cloud', cls: 'text-slate-500' },
};

export function ConnectorsView({ activeWorkspace }: ConnectorsViewProps) {
  const [marketplace, setMarketplace] = useState<MarketplaceItem[]>([]);
  const [credentials, setCredentials] = useState<VaultCredentialMeta[]>([]);
  const [docs, setDocs] = useState<WorkspaceDoc[]>([]);
  const [selectedCreds, setSelectedCreds] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<'all' | 'connected' | 'official'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Docs form
  const [docTitle, setDocTitle] = useState('');
  const [docContent, setDocContent] = useState('');
  const [savingDoc, setSavingDoc] = useState(false);

  const [disconnectTarget, setDisconnectTarget] = useState<MarketplaceItem | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  const canManage = ['personal_owner', 'workspace_owner', 'org_admin', 'developer'].includes(
    activeWorkspace.role
  );
  const canWriteDocs = activeWorkspace.role !== 'viewer' && activeWorkspace.role !== 'billing_admin';

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [mktRes, vaultRes, docsRes] = await Promise.all([
        api.getMarketplace(activeWorkspace.id),
        api.getVaultCredentials(activeWorkspace.id),
        api.getDocs(activeWorkspace.id),
      ]);
      setMarketplace(mktRes.marketplace);
      setCredentials(vaultRes.credentials.filter((c) => c.status === 'active'));
      setDocs(docsRes.docs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load connected applications.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace.id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleConnect(item: MarketplaceItem) {
    setError(null);
    setFeedback(null);
    try {
      const credId = selectedCreds[item.connectorKey] || null;
      await api.connectApp(activeWorkspace.id, {
        connectorKey: item.connectorKey,
        credentialId: credId,
      });
      setFeedback(`Connected ${item.name} inside ${activeWorkspace.name}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to connect integration.');
    }
  }

  async function handleConfirmDisconnect() {
    if (!disconnectTarget) return;
    setDisconnecting(true);
    try {
      await api.disconnectApp(activeWorkspace.id, disconnectTarget.connectorKey);
      setFeedback(`Disconnected ${disconnectTarget.name}.`);
      setDisconnectTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to disconnect integration.');
    } finally {
      setDisconnecting(false);
    }
  }

  async function handleCreateDoc(e: React.FormEvent) {
    e.preventDefault();
    if (!docTitle.trim() || !docContent.trim()) return;
    setSavingDoc(true);
    setError(null);
    try {
      await api.createDoc(activeWorkspace.id, {
        title: docTitle.trim(),
        content: docContent.trim(),
      });
      setDocTitle('');
      setDocContent('');
      setFeedback('Saved document to tenant-isolated MARCO-POLIT Workspace Knowledge.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save workspace document.');
    } finally {
      setSavingDoc(false);
    }
  }

  async function handleDeleteDoc(docId: string) {
    try {
      await api.deleteDoc(activeWorkspace.id, docId);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete document.');
    }
  }

  const visibleItems = marketplace.filter((item) => {
    if (filter === 'connected') return item.connectionStatus === 'connected';
    if (filter === 'official') return item.supportTier === 'official';
    return true;
  });

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Connected Apps &amp; Marketplace
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Connect supported tools for {activeWorkspace.name}. Support levels are strictly
            categorized—unsupported capabilities are never advertised as available.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
          {(
            [
              ['all', 'All Integrations'],
              ['connected', 'Connected'],
              ['official', 'Official Only'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                filter === id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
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

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Loading MARCO-POLIT Marketplace connectors...
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {visibleItems.map((item) => {
            const tierMeta = TIER_LABELS[item.supportTier];
            const isConnected = item.connectionStatus === 'connected';
            const killDisabled = Boolean(item.killSwitchDisabled);
            const canConnectDirectly =
              !killDisabled &&
              (item.supportTier === 'official' || item.supportTier === 'oauth_configurable');
            const readCount = item.tools.filter((t) => t.riskLevel === 'read_only').length;
            const writeCount = item.tools.filter((t) => t.riskLevel === 'consequential').length;

            return (
              <article
                key={item.connectorKey}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">{item.name}</h2>
                      <p className="mt-0.5 text-xs text-slate-500">
                        <span>{item.category}</span>
                        <span aria-hidden="true"> · </span>
                        <span className={`font-medium ${tierMeta.cls}`}>{tierMeta.label}</span>
                        <span aria-hidden="true"> · </span>
                        <span
                          className={
                            killDisabled
                              ? 'font-medium text-red-700'
                              : isConnected
                              ? 'font-medium text-emerald-700'
                              : 'text-slate-500'
                          }
                        >
                          {killDisabled
                            ? 'Disabled by Safety Control'
                            : isConnected
                            ? 'Connected'
                            : 'Disconnected'}
                        </span>
                      </p>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 shrink-0">
                      v{item.version}
                    </span>
                  </div>
                  <p className="text-sm text-slate-600">{item.description}</p>
                  <dl className="grid gap-1.5 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Publisher / Review</dt>
                      <dd className="text-right font-medium text-slate-800">
                        {item.publisher} ({item.verificationStatus} · {item.lastReviewedAt})
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Plan / Permissions</dt>
                      <dd className="text-right text-slate-800">
                        {item.requiredSubscription} · {readCount} read / {writeCount} write tool(s)
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Scope &amp; Limitations</dt>
                      <dd className="mt-0.5 text-slate-700">
                        {item.permissionsSummary} {item.knownLimitations}
                      </dd>
                    </div>
                  </dl>
                  {item.tools.length > 0 && (
                    <p className="font-mono text-xs text-slate-500">
                      Tools: {item.tools.map((t) => `${t.name} (${t.riskLevel === 'consequential' ? 'write/approval' : 'read'})`).join(', ')}
                    </p>
                  )}
                </div>

                {canConnectDirectly && canManage && (
                  <div className="border-t border-slate-100 pt-3 flex flex-wrap items-center gap-2">
                    {(item.authMode === 'vault_token' || item.authMode === 'oauth') && (
                      <select
                        aria-label={`Select Vault credential for ${item.name}`}
                        value={selectedCreds[item.connectorKey] ?? item.credentialId ?? ''}
                        onChange={(e) =>
                          setSelectedCreds((prev) => ({
                            ...prev,
                            [item.connectorKey]: e.target.value,
                          }))
                        }
                        className="flex-1 min-w-[180px] min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                      >
                        <option value="">
                          {item.connectorKey === 'http_webhook'
                            ? 'Optional Vault Bearer Token'
                            : 'Select Vault Credential'}
                        </option>
                        {credentials.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label} ({c.maskedHint})
                          </option>
                        ))}
                      </select>
                    )}

                    <button
                      type="button"
                      onClick={() => handleConnect(item)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
                    >
                      <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{isConnected ? 'Update Link' : 'Connect'}</span>
                    </button>

                    {isConnected && (
                      <button
                        type="button"
                        onClick={() => setDisconnectTarget(item)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Unplug className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Disconnect</span>
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Built-in MARCO-POLIT Workspace Knowledge (Docs) */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            MARCO-POLIT Workspace Knowledge Documents
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Documents stored here are strictly isolated to {activeWorkspace.name} and exposed via
            the <span className="font-mono">one_docs</span> connector (`docs.list`, `docs.read`,
            `docs.write`).
          </p>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <form onSubmit={handleCreateDoc} className="space-y-3">
            <div>
              <label htmlFor="doc-title" className="block text-xs font-medium text-slate-700">
                Document Title
              </label>
              <input
                id="doc-title"
                type="text"
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                disabled={!canWriteDocs || savingDoc}
                placeholder="e.g. Incident Response Checklist"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label htmlFor="doc-content" className="block text-xs font-medium text-slate-700">
                Content
              </label>
              <textarea
                id="doc-content"
                rows={3}
                value={docContent}
                onChange={(e) => setDocContent(e.target.value)}
                disabled={!canWriteDocs || savingDoc}
                placeholder="Write workspace knowledge notes..."
                className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={!canWriteDocs || savingDoc || !docTitle.trim() || !docContent.trim()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <FilePlus2 className="h-4 w-4" aria-hidden="true" />
              <span>{savingDoc ? 'Saving...' : 'Save Workspace Document'}</span>
            </button>
          </form>

          <div className="space-y-2">
            {docs.length === 0 ? (
              <p className="text-sm text-slate-500">No documents saved in this workspace yet.</p>
            ) : (
              docs.map((d) => (
                <div
                  key={d.id}
                  className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 p-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">{d.title}</p>
                    <p className="mt-1 text-xs text-slate-600 line-clamp-2">{d.content}</p>
                    <p className="mt-1 font-mono text-[11px] text-slate-400">
                      ID: {d.id} · Updated {new Date(d.updatedAt).toLocaleDateString()}
                    </p>
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => handleDeleteDoc(d.id)}
                      aria-label={`Delete document ${d.title}`}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(disconnectTarget)}
        title="Disconnect Application"
        description={`Disconnect ${disconnectTarget?.name} from ${activeWorkspace.name}? Tools provided by this connector will immediately stop executing.`}
        confirmLabel="Disconnect"
        danger
        busy={disconnecting}
        onCancel={() => setDisconnectTarget(null)}
        onConfirm={handleConfirmDisconnect}
      />
    </div>
  );
}
