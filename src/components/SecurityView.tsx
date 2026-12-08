import { useEffect, useState } from 'react';
import { RefreshCw, Shield, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { RoleDefinition, SessionInfo, WorkspaceSummary } from '../types';
import { ConfirmDialog } from './ConfirmDialog';

interface SecurityViewProps {
  activeWorkspace: WorkspaceSummary;
  onSessionRevokedCurrent: () => void;
}

export function SecurityView({ activeWorkspace, onSessionRevokedCurrent }: SecurityViewProps) {
  const [roles, setRoles] = useState<RoleDefinition[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [revokeSessionTarget, setRevokeSessionTarget] = useState<SessionInfo | null>(null);
  const [revoking, setRevoking] = useState(false);

  async function loadSecurityData() {
    setLoading(true);
    setError(null);
    try {
      const [rRes, sRes] = await Promise.all([api.getRoles(), api.getSessions()]);
      setRoles(rRes.roles);
      setSessions(sRes.sessions);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load security settings.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadSecurityData();
  }, []);

  async function handleRotateSession() {
    setRotating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.rotateSession();
      setNotice(`Rotated active session token to ${res.sessionId.slice(0, 8)}.`);
      await loadSecurityData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not rotate session.');
    } finally {
      setRotating(false);
    }
  }

  async function confirmRevokeSession() {
    if (!revokeSessionTarget) return;
    setRevoking(true);
    setError(null);
    try {
      await api.revokeSession(revokeSessionTarget.id);
      const wasCurrent = revokeSessionTarget.isCurrent;
      setRevokeSessionTarget(null);
      if (wasCurrent) {
        onSessionRevokedCurrent();
        return;
      }
      setNotice('Session revoked.');
      await loadSecurityData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not revoke session.');
    } finally {
      setRevoking(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Permissions &amp; Security
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Inspect server-enforced RBAC roles in {activeWorkspace.name} and manage your
          authenticated sessions.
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
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {notice}
        </div>
      )}

      <section aria-labelledby="sessions-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 id="sessions-heading" className="text-base font-semibold text-slate-900">
              Active &amp; Recent Sessions
            </h2>
            <p className="text-xs text-slate-500">
              Session tokens are stored as SHA-256 hashes in the database and delivered via
              HttpOnly cookies.
            </p>
          </div>
          <button
            type="button"
            onClick={handleRotateSession}
            disabled={rotating}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>{rotating ? 'Rotating...' : 'Rotate Current Session'}</span>
          </button>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          {loading ? (
            <div className="p-6 text-sm text-slate-500">Loading sessions...</div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Session ID</th>
                  <th className="px-4 py-3">Client / User Agent</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Last Active</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {sessions.map((s) => {
                  const active = !s.revokedAt;
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-700">
                        {s.id.slice(0, 8)} {s.isCurrent ? '(Current)' : ''}
                      </td>
                      <td className="max-w-xs truncate px-4 py-3 text-xs text-slate-600">
                        {s.userAgent || 'Browser'}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span className={active ? 'font-medium text-emerald-700' : 'text-slate-500'}>
                          {active ? 'Active' : 'Revoked'}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500">
                        {new Date(s.lastSeenAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {active ? (
                          <button
                            type="button"
                            onClick={() => setRevokeSessionTarget(s)}
                            aria-label={`Revoke session ${s.id.slice(0, 8)}`}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Revoke</span>
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section aria-labelledby="rbac-heading" className="space-y-4">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-blue-600" aria-hidden="true" />
          <h2 id="rbac-heading" className="text-base font-semibold text-slate-900">
            MARCO-POLIT Guard Role-Permission Matrix
          </h2>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Scope</th>
                <th className="px-4 py-3">Granted Backend Capabilities</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {roles.map((r) => (
                <tr key={r.role} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">
                    {r.label}
                    {r.role === activeWorkspace.role ? ' (Your Role)' : ''}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                    {r.invitable ? 'Organization Invitable' : 'Owner Only'}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">
                    {r.permissions.join(' · ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(revokeSessionTarget)}
        title="Revoke Authenticated Session"
        description={
          revokeSessionTarget?.isCurrent
            ? 'Revoking your current session will immediately sign you out of MARCO-POLIT.'
            : 'Revoking this session immediately invalidates its token across all API endpoints.'
        }
        confirmLabel="Revoke Session"
        busy={revoking}
        onConfirm={confirmRevokeSession}
        onCancel={() => setRevokeSessionTarget(null)}
      />
    </div>
  );
}
