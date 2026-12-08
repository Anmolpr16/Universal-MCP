import { useCallback, useEffect, useState } from 'react';
import { Save, ShieldAlert, ShieldCheck, UserX, GlobeLock, PowerOff } from 'lucide-react';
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

  // Operator Emergency State
  const [operatorStatus, setOperatorStatus] = useState<{
    configuredMode: 'env' | 'claimed' | 'unclaimed';
    isPlatformAdmin: boolean;
    isOperatorSession: boolean;
    requiresEmailAllowlist: boolean;
  } | null>(null);
  const [passcode, setPasscode] = useState('');
  const [suspendUserId, setSuspendUserId] = useState('');
  const [suspendReason, setSuspendReason] = useState('');
  const [blockIp, setBlockIp] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const [killSwitchKey, setKillSwitchKey] = useState('checkout_disabled');
  const [killSwitchEnabled, setKillSwitchEnabled] = useState(true);
  const [killSwitchReason, setKillSwitchReason] = useState('');
  const [operatorLoading, setOperatorLoading] = useState(false);

  const canEdit = ['personal_owner', 'workspace_owner', 'org_admin'].includes(activeWorkspace.role);

  const loadPolicy = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, opRes] = await Promise.all([
        api.getAdminPolicy(activeWorkspace.id),
        api.getOperatorStatus().catch(() => null),
      ]);
      setRequireApprovalForWrites(res.policy.requireApprovalForWrites);
      setAllowCustomEgress(res.policy.allowCustomEgress);
      setRetentionDays(res.policy.retentionDays);
      if (opRes) {
        setOperatorStatus(opRes);
      }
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
      setFeedback('Workspace governance policy updated and logged to MARCO-POLIT Logs.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save workspace policy.');
    } finally {
      setSaving(false);
    }
  }

  async function handleOperatorAction(action: () => Promise<unknown>, successMsg: string) {
    setOperatorLoading(true);
    setError(null);
    setFeedback(null);
    try {
      await action();
      const st = await api.getOperatorStatus();
      setOperatorStatus(st);
      setFeedback(successMsg);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Operator emergency action failed.');
    } finally {
      setOperatorLoading(false);
    }
  }

  return (
    <div className="space-y-12">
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
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-5 max-w-2xl shadow-sm"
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
                    Allow Custom HTTPS Connector Egress (MARCO-POLIT Studio)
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

      {/* Part 18 Emergency Controls & Incident Response Panel */}
      <section className="space-y-6 pt-6 border-t border-slate-200">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-amber-600" />
              Platform Emergency &amp; Incident Response Controls
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Authorized platform operators can execute emergency containment actions, rotate credentials, suspend compromised accounts, and toggle global kill switches.
            </p>
          </div>
          {operatorStatus && (
            <div className={`px-3 py-1.5 rounded-full text-xs font-semibold flex items-center gap-1.5 ${operatorStatus.isOperatorSession ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700'}`}>
              {operatorStatus.isOperatorSession ? <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> : <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />}
              <span>{operatorStatus.isOperatorSession ? 'Operator Session Active' : 'Operator Unverified / Standard'}</span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Operator Authentication / Bootstrap */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-700">
              Operator Authorization
            </h3>
            <p className="text-xs text-slate-500">
              {operatorStatus?.configuredMode === 'unclaimed'
                ? 'Platform operator mode is unclaimed. Enter a secure bootstrap passcode to claim operator rights.'
                : 'Enter your operator passcode to authorize emergency containment actions.'}
            </p>
            <div className="space-y-3">
              <input
                type="password"
                placeholder="Operator Passcode"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm font-mono"
              />
              <div className="flex gap-3">
                {operatorStatus?.configuredMode === 'unclaimed' && (
                  <button
                    type="button"
                    disabled={operatorLoading || !passcode}
                    onClick={() => handleOperatorAction(() => api.bootstrapOperator(passcode), 'Platform operator bootstrapped successfully.')}
                    className="px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-semibold hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Bootstrap Operator
                  </button>
                )}
                <button
                  type="button"
                  disabled={operatorLoading || !passcode}
                  onClick={() => handleOperatorAction(() => api.verifyOperator(passcode), 'Operator session authenticated.')}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 disabled:opacity-50"
                >
                  Verify Operator Session
                </button>
              </div>
            </div>
          </div>

          {/* Global Kill Switch */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-700 flex items-center gap-2">
              <PowerOff className="h-4 w-4 text-red-600" />
              Global Feature &amp; Checkout Kill Switch
            </h3>
            <p className="text-xs text-slate-500">
              Instantly disable checkout, remote MCP gateways, or custom connectors platform-wide during active incidents.
            </p>
            <div className="space-y-3">
              <select
                value={killSwitchKey}
                onChange={(e) => setKillSwitchKey(e.target.value)}
                className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm bg-white"
              >
                <option value="checkout_disabled">Checkout &amp; Billing (checkout_disabled)</option>
                <option value="mcp_gateway_disabled">MCP Gateway (mcp_gateway_disabled)</option>
                <option value="custom_connectors_disabled">Custom Connectors (custom_connectors_disabled)</option>
                <option value="maintenance_mode">Platform Maintenance Mode (maintenance_mode)</option>
              </select>
              <div className="flex items-center gap-3">
                <label className="text-sm font-medium text-slate-700 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={killSwitchEnabled}
                    onChange={(e) => setKillSwitchEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-red-600"
                  />
                  <span>Enable Kill Switch (Restrict Action)</span>
                </label>
              </div>
              <input
                type="text"
                placeholder="Incident ticket / justification reason..."
                value={killSwitchReason}
                onChange={(e) => setKillSwitchReason(e.target.value)}
                className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm"
              />
              <button
                type="button"
                disabled={operatorLoading || !killSwitchReason}
                onClick={() => handleOperatorAction(() => api.toggleOperatorFlag(killSwitchKey, killSwitchEnabled, killSwitchReason), `Kill switch ${killSwitchKey} updated.`)}
                className="px-4 py-2 bg-red-600 text-white rounded-lg text-sm font-semibold hover:bg-red-700 disabled:opacity-50"
              >
                Apply Kill Switch Action
              </button>
            </div>
          </div>

          {/* Account Takeover Suspension */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-700 flex items-center gap-2">
              <UserX className="h-4 w-4 text-red-600" />
              Suspend Compromised Account
            </h3>
            <p className="text-xs text-slate-500">
              Revoke all active user sessions, tokens, and MCP connections for a compromised user ID.
            </p>
            <div className="space-y-3">
              <input
                type="text"
                placeholder="Target User UUID"
                value={suspendUserId}
                onChange={(e) => setSuspendUserId(e.target.value)}
                className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm font-mono"
              />
              <input
                type="text"
                placeholder="Suspension reason (e.g. Incident #402)"
                value={suspendReason}
                onChange={(e) => setSuspendReason(e.target.value)}
                className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm"
              />
              <button
                type="button"
                disabled={operatorLoading || !suspendUserId || !suspendReason}
                onClick={() => handleOperatorAction(() => api.suspendAccount(suspendUserId, suspendReason), `Account ${suspendUserId} suspended successfully.`)}
                className="px-4 py-2 bg-red-600 text-white rounded-lg text-sm font-semibold hover:bg-red-700 disabled:opacity-50"
              >
                Suspend Account &amp; Revoke Sessions
              </button>
            </div>
          </div>

          {/* Traffic Restriction / IP Block */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-700 flex items-center gap-2">
              <GlobeLock className="h-4 w-4 text-amber-600" />
              Restrict Suspicious Traffic
            </h3>
            <p className="text-xs text-slate-500">
              Instantly block incoming traffic from malicious IP addresses or CIDR prefixes during DDoS or credential stuffing attacks.
            </p>
            <div className="space-y-3">
              <input
                type="text"
                placeholder="IP Address or CIDR (e.g. 203.0.113.50)"
                value={blockIp}
                onChange={(e) => setBlockIp(e.target.value)}
                className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm font-mono"
              />
              <input
                type="text"
                placeholder="Block justification reason..."
                value={blockReason}
                onChange={(e) => setBlockReason(e.target.value)}
                className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm"
              />
              <button
                type="button"
                disabled={operatorLoading || !blockIp || !blockReason}
                onClick={() => handleOperatorAction(() => api.addTrafficRestriction('ip', blockIp, blockReason), `IP address ${blockIp} blocked successfully.`)}
                className="px-4 py-2 bg-amber-600 text-white rounded-lg text-sm font-semibold hover:bg-amber-700 disabled:opacity-50"
              >
                Apply Traffic Block Rule
              </button>
            </div>
          </div>
        </div>
      </section>

      <ModulesRoadmapView />
    </div>
  );
}

