import { useCallback, useEffect, useState } from 'react';
import { LifeBuoy, RefreshCw, Send, ShieldAlert } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type {
  FeatureFlagItem,
  ServiceStatusPayload,
  SupportFeedbackItem,
  WorkspaceSummary,
} from '../types';

interface HelpSupportViewProps {
  activeWorkspace: WorkspaceSummary;
}

const HELP_GUIDES: Array<{ title: string; summary: string }> = [
  {
    title: '1. Account Creation, Verification & Recovery',
    summary:
      'Accounts require 18+ age confirmation during registration. Self-service password reset and email verification flows must be enabled before Stage 2/3 public onboarding.',
  },
  {
    title: '2. Personal vs. Organization Workspaces & Invitations',
    summary:
      'Every account receives a Personal workspace. Create Organization workspaces under My Workspaces to invite members by email with 7-day expiring role invitations.',
  },
  {
    title: '3. Roles & Least-Privilege Permissions',
    summary:
      '7 roles (personal_owner, workspace_owner, org_admin, billing_admin, developer, member, viewer) separate billing, developer API access, write approvals, and read-only views.',
  },
  {
    title: '4. Connecting Cloud AI Models (BYO API Keys)',
    summary:
      'Add your Gemini, OpenAI, Anthropic, or custom HTTPS endpoint key in MARCO-POLIT Vault first, then bind it to a workspace model profile in AI Models.',
  },
  {
    title: '5. Credential Vault, Rotation & Revocation',
    summary:
      'Secrets are encrypted server-side with AES-256-GCM per-secret data keys. Plaintext keys never return to the browser; rotate or cryptographically shred compromised keys anytime.',
  },
  {
    title: '6. Connecting Apps & Reviewing Trust Tiers',
    summary:
      'Official connectors (one_docs, GitHub, HTTPS Webhook) and OAuth-configurable connectors clearly list permissions and limitations. Community/experimental manifests require Custom Studio review.',
  },
  {
    title: '7. Connecting External MCP Clients',
    summary:
      'Issue a workspace-scoped Personal Access Token (one_pat_...) in Developer & Monitor, then point compatible MCP clients to /api/v1/mcp/gateway.',
  },
  {
    title: '8. Consequential Tool Approvals & Troubleshooting',
    summary:
      'Write tools (docs.write, docs.delete, github.create_issue, http.post_json) pause at pending_approval until approved by an authorized reviewer. Check Activity & Audit using correlation IDs.',
  },
  {
    title: '9. Subscriptions, Quotas, Cancellation & Refunds',
    summary:
      'Subscriptions, seats, and monthly quotas are enforced per workspace. Live card processing is disabled pre-GA; sandbox checkout tests idempotency and webhooks only.',
  },
  {
    title: '10. Data Export & Permanent Account Deletion',
    summary:
      'Download your non-secret profile, documents, and recent audit export as JSON or permanently delete your account and active sessions inside Account Settings.',
  },
];

const STATUS_STYLE: Record<string, string> = {
  operational: 'text-emerald-700',
  degraded: 'text-amber-700',
  sandbox_only: 'text-blue-700',
  disabled: 'text-slate-500',
  outage: 'text-red-700',
};

export function HelpSupportView({ activeWorkspace }: HelpSupportViewProps) {
  const [status, setStatus] = useState<ServiceStatusPayload | null>(null);
  const [flags, setFlags] = useState<FeatureFlagItem[]>([]);
  const [feedbackList, setFeedbackList] = useState<SupportFeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [category, setCategory] = useState<SupportFeedbackItem['category']>('bug');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [consentToContact, setConsentToContact] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const canReadFlags = ['personal_owner', 'workspace_owner', 'org_admin', 'developer'].includes(
    activeWorkspace.role
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [statusRes, fbRes] = await Promise.all([
        api.getServiceStatus(),
        api.getFeedback(activeWorkspace.id),
      ]);
      setStatus(statusRes);
      setFeedbackList(fbRes.feedback);
      if (canReadFlags) {
        const flagRes = await api.getFeatureFlags(activeWorkspace.id);
        setFlags(flagRes.flags);
      } else {
        setFlags([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load service status.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace.id, canReadFlags]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleSubmitFeedback(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await api.submitFeedback(activeWorkspace.id, {
        category,
        subject: subject.trim(),
        message: message.trim(),
        consentToContact,
      });
      setSubject('');
      setMessage('');
      setConsentToContact(false);
      setNotice('Support & feedback report recorded for this workspace.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not submit feedback.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Help Centre, Support &amp; Service Status
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Inspect live component probes, read operational guides, and submit structured feedback
            for {activeWorkspace.name}.
          </p>
        </div>
        <button
          type="button"
          onClick={loadAll}
          disabled={loading}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Refresh Status</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {/* Live Service Status (Never falsified healthy state) */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Live Component Status</h2>
            <p className="text-xs text-slate-500">
              {status ? `${status.releaseStage} · Checked ${new Date(status.checkedAt).toLocaleTimeString()}` : 'Probing subsystems...'}
            </p>
          </div>
          {status && (
            <span className="font-mono text-xs font-semibold text-slate-700">
              State: {status.overallStatus}
            </span>
          )}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          {(status?.components ?? []).map((comp) => (
            <div key={comp.id} className="rounded-lg border border-slate-200 p-3.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold text-slate-900">{comp.name}</p>
                <span className={`font-mono font-semibold ${STATUS_STYLE[comp.status] ?? 'text-slate-700'}`}>
                  {comp.status}
                </span>
              </div>
              <p className="mt-1 text-slate-600">{comp.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Support Channels & Secret-Handling Warning */}
      <section className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-center gap-2">
            <LifeBuoy className="h-5 w-5 text-blue-600" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">Support &amp; Trust Contacts</h2>
          </div>
          <div className="rounded-lg border border-amber-300 bg-amber-50/70 p-3.5 text-xs text-amber-950 flex items-start gap-2.5">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
            <p>
              <strong>Security Rule:</strong> Support staff will never ask for your password, API
              keys, OAuth refresh tokens, or Personal Access Tokens. Never paste secrets into
              support tickets.
            </p>
          </div>
          <dl className="space-y-2 text-xs text-slate-600">
            <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
              <dt className="font-medium text-slate-700">General &amp; Billing Support</dt>
              <dd className="font-mono text-slate-500">[Configure verified support email pre-GA]</dd>
            </div>
            <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
              <dt className="font-medium text-slate-700">Security Incident Contact</dt>
              <dd className="font-mono text-slate-500">[Configure security contact pre-GA]</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="font-medium text-slate-700">Privacy / Grievance Officer</dt>
              <dd className="font-mono text-slate-500">[Configure DPDP grievance contact pre-GA]</dd>
            </div>
          </dl>
        </div>

        {/* Structured User Feedback Form */}
        <form
          onSubmit={handleSubmitFeedback}
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
        >
          <h2 className="text-base font-semibold text-slate-900">Submit Feedback or Issue Report</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="fb-category" className="block text-xs font-medium text-slate-700">
                Category
              </label>
              <select
                id="fb-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as SupportFeedbackItem['category'])}
                className="mt-1 w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
              >
                <option value="bug">Bug Report</option>
                <option value="feature">Feature Request</option>
                <option value="integration">Integration Request</option>
                <option value="ux">User Experience</option>
                <option value="performance">Performance Complaint</option>
                <option value="billing">Billing Question</option>
                <option value="security">Security Report</option>
              </select>
            </div>
            <div>
              <label htmlFor="fb-subject" className="block text-xs font-medium text-slate-700">
                Subject
              </label>
              <input
                id="fb-subject"
                type="text"
                required
                minLength={3}
                maxLength={120}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Brief summary (no API keys)"
                className="mt-1 w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs text-slate-900"
              />
            </div>
          </div>
          <div>
            <label htmlFor="fb-message" className="block text-xs font-medium text-slate-700">
              Details
            </label>
            <textarea
              id="fb-message"
              required
              minLength={10}
              maxLength={2000}
              rows={3}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Describe steps, workspace behavior, or requested integration..."
              className="mt-1 w-full rounded-lg border border-slate-300 p-3 text-xs text-slate-900"
            />
          </div>
          <label className="flex items-start gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={consentToContact}
              onChange={(e) => setConsentToContact(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
            />
            <span>I consent to MARCO-POLIT contacting me about this report (optional).</span>
          </label>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{submitting ? 'Submitting...' : 'Submit Feedback'}</span>
          </button>

          {feedbackList.length > 0 && (
            <div className="border-t border-slate-100 pt-3 space-y-1.5">
              <p className="text-xs font-semibold text-slate-700">Recent Workspace Reports</p>
              {feedbackList.slice(0, 3).map((fb) => (
                <div key={fb.id} className="rounded-lg bg-slate-50 px-3 py-2 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="font-medium text-slate-900">{fb.subject}</span>
                    <span className="font-mono text-slate-500">
                      {fb.category} · {fb.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </form>
      </section>

      {/* Help Centre Reference Guides */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Help Centre Documentation</h2>
        <div className="grid gap-3 md:grid-cols-2">
          {HELP_GUIDES.map((g) => (
            <div key={g.title} className="rounded-lg border border-slate-200 p-4 text-xs">
              <h3 className="font-semibold text-slate-900">{g.title}</h3>
              <p className="mt-1 leading-relaxed text-slate-600">{g.summary}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Server-Side Feature Flags Visibility */}
      {canReadFlags && flags.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">
            Active Server-Side Feature Flags &amp; Kill Switches
          </h2>
          <p className="text-xs text-slate-500">
            Evaluated server-side per request; emergency kill switches disable specific connectors
            or modules without tearing down unrelated workspace services.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Flag Key</th>
                  <th className="py-2 pr-3">State</th>
                  <th className="py-2 pr-3">Rollout</th>
                  <th className="py-2">Scope</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {flags.map((f) => (
                  <tr key={f.flagKey}>
                    <td className="py-2 pr-3 font-mono text-slate-900">{f.flagKey}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={
                          f.activeForWorkspace
                            ? 'font-medium text-emerald-700'
                            : 'font-medium text-slate-500'
                        }
                      >
                        {f.activeForWorkspace ? 'Enabled' : 'Disabled'}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono tabular-nums text-slate-600">
                      {f.rolloutPercent}%
                    </td>
                    <td className="py-2 text-slate-600">{f.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
