import { useEffect, useState } from 'react';
import { ScrollText, Search } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { AuditLogEntry, WorkspaceSummary } from '../types';

interface AuditViewProps {
  activeWorkspace: WorkspaceSummary;
}

export function AuditView({ activeWorkspace }: AuditViewProps) {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [query, setQuery] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | 'success' | 'denied' | 'failure'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadLogs(qVal = query, outVal = outcomeFilter) {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAuditLogs(activeWorkspace.id, {
        q: qVal,
        outcome: outVal,
      });
      setLogs(res.logs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadLogs(query, outcomeFilter);
  }, [activeWorkspace.id, outcomeFilter]);

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Activity &amp; Audit History
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Tenant-scoped audit trail for {activeWorkspace.name}. Secret values are automatically
          redacted prior to persistence.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadLogs(query, outcomeFilter);
          }}
          className="flex flex-1 min-w-[240px] max-w-md items-center gap-2"
        >
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <label htmlFor="audit-search" className="sr-only">
              Search audit actions, actors, or correlation IDs
            </label>
            <input
              id="audit-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by action, email, or correlation ID"
              className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>
          <button
            type="submit"
            className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            Search
          </button>
        </form>

        <div
          role="group"
          aria-label="Filter audit logs by outcome"
          className="flex items-center gap-1 rounded-lg bg-slate-100 p-1"
        >
          {(['all', 'success', 'denied', 'failure'] as const).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setOutcomeFilter(status)}
              className={`min-h-[34px] rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                outcomeFilter === status
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {status}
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

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        {loading ? (
          <div className="p-6 text-sm text-slate-500">Loading audit events...</div>
        ) : logs.length === 0 ? (
          <div className="p-8 text-center">
            <ScrollText className="mx-auto h-8 w-8 text-slate-400" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-slate-900">
              No matching audit events
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Workspace activity such as credential storage, invitations, and role changes will
              appear here.
            </p>
          </div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Outcome</th>
                <th className="px-4 py-3">Details &amp; Correlation ID</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {logs.map((entry) => (
                <tr key={entry.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                    {new Date(entry.createdAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs font-medium text-slate-900 whitespace-nowrap">
                    {entry.action}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-700">
                    {entry.actorEmail ?? 'System'}
                  </td>
                  <td className="px-4 py-3 text-xs whitespace-nowrap">
                    <span
                      className={`font-medium capitalize ${
                        entry.outcome === 'success'
                          ? 'text-emerald-700'
                          : entry.outcome === 'denied'
                          ? 'text-amber-700'
                          : 'text-red-700'
                      }`}
                    >
                      {entry.outcome}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-500">
                    <span>
                      {Object.entries(entry.metadata)
                        .map(([k, v]) => `${k}: ${String(v)}`)
                        .join(' · ') || '—'}
                    </span>
                    <span className="text-slate-300"> · </span>
                    <span>cid:{entry.correlationId.slice(0, 8)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
