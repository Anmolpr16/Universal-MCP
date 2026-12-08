import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Blocks,
  Bot,
  CreditCard,
  GitBranch,
  KeyRound,
  Layers,
  Network,
  Search,
  Wrench,
} from 'lucide-react';
import { api } from '../api/client';
import type { NavSection, ToolApprovalItem, ToolDescriptor, UserProfile, WorkspaceSummary } from '../types';

interface HomeDashboardProps {
  user: UserProfile;
  activeWorkspace: WorkspaceSummary;
  workspaces: WorkspaceSummary[];
  onNavigate: (section: NavSection) => void;
}

const ROLE_DISPLAY: Record<string, string> = {
  personal_owner: 'Personal Owner',
  workspace_owner: 'Workspace Owner',
  org_admin: 'Organization Admin',
  billing_admin: 'Billing Admin',
  developer: 'Developer',
  member: 'Member',
  viewer: 'Read-only Viewer',
};

export function HomeDashboard({
  user,
  activeWorkspace,
  workspaces,
  onNavigate,
}: HomeDashboardProps) {
  const [tools, setTools] = useState<ToolDescriptor[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<ToolApprovalItem[]>([]);
  const [toolSearch, setToolSearch] = useState('');
  const [showOnboarding, setShowOnboarding] = useState(true);

  useEffect(() => {
    let active = true;
    async function loadSummary() {
      try {
        const toolsRes = await api.getTools(activeWorkspace.id);
        if (active) setTools(toolsRes.tools);
        if (activeWorkspace.role !== 'viewer' && activeWorkspace.role !== 'billing_admin') {
          const appRes = await api.getApprovals(activeWorkspace.id);
          if (active) {
            setPendingApprovals(appRes.approvals.filter((a) => a.status === 'pending'));
          }
        } else if (active) {
          setPendingApprovals([]);
        }
      } catch {
        // Keep home resilient even if specific sub-calls fail
      }
    }
    loadSummary();
    return () => {
      active = false;
    };
  }, [activeWorkspace.id, activeWorkspace.role]);

  const filteredTools = tools.filter((t) => {
    const q = toolSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      t.name.toLowerCase().includes(q) ||
      t.description.toLowerCase().includes(q) ||
      t.connectorKey.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-6">
        <p className="text-xs font-medium text-blue-600">Active Environment</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl [text-wrap:balance]">
          Welcome, {user.displayName}
        </h1>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span>
            Workspace: <strong className="font-semibold text-slate-900">{activeWorkspace.name}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span className="capitalize">
            {activeWorkspace.workspaceType} ({activeWorkspace.useCase})
          </span>
          <span aria-hidden="true">·</span>
          <span>Role: {ROLE_DISPLAY[activeWorkspace.role] ?? activeWorkspace.role}</span>
        </div>
      </div>

      {showOnboarding && (
        <section
          aria-label="Getting started and safety checklist"
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Getting Started with MARCO-POLIT (Least-Privilege Setup)
              </h2>
              <p className="text-xs text-slate-500">
                Broad write permissions are never pre-enabled—every connector and key stays under
                your workspace control.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigate('support')}
                className="text-xs font-medium text-blue-600 hover:underline"
              >
                Open Help &amp; Status
              </button>
              <button
                type="button"
                onClick={() => setShowOnboarding(false)}
                className="rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50"
              >
                Dismiss
              </button>
            </div>
          </div>
          <ol className="grid gap-2 text-xs text-slate-600 sm:grid-cols-2 lg:grid-cols-3 list-decimal list-inside">
            <li>Store your AI or app API keys inside <strong>Credential Vault</strong> (AES-256-GCM encrypted).</li>
            <li>Connect only supported apps in <strong>Connected Apps</strong>; inspect trust tiers first.</li>
            <li>Keep write approvals enabled in <strong>Tool Catalogue</strong> &amp; <strong>Organization Admin</strong>.</li>
            <li>Issue scoped PATs in <strong>Developer &amp; Monitor</strong> for external MCP clients.</li>
            <li>Review every action in <strong>Activity &amp; Audit</strong> and revoke keys or sessions anytime.</li>
            <li>Track monthly tool limits and sandbox billing terms under <strong>Usage &amp; Billing</strong>.</li>
          </ol>
        </section>
      )}

      {pendingApprovals.length > 0 && (
        <section
          aria-label="Pending tool approvals alert"
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-amber-300 bg-amber-50/70 px-5 py-4"
        >
          <div>
            <p className="text-sm font-semibold text-slate-900">
              {pendingApprovals.length} consequential tool execution(s) awaiting approval
            </p>
            <p className="text-xs text-slate-600">
              Review requested parameters before granting execution access in {activeWorkspace.name}.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('tools')}
            className="min-h-[38px] rounded-lg bg-amber-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 whitespace-nowrap"
          >
            Review Approvals
          </button>
        </section>
      )}

      <section aria-label="Workspace overview metrics" className="grid gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Workspaces</p>
          <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {workspaces.length}
          </p>
          <p className="mt-1 text-xs text-slate-500">DB-enforced tenant memberships</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Workspace Members</p>
          <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {activeWorkspace.memberCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">Role-scoped in {activeWorkspace.name}</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Vault Credentials</p>
          <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {activeWorkspace.credentialCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">AES-256-GCM envelope encrypted</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Authorized Tools</p>
          <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {tools.filter((t) => t.enabled).length}
          </p>
          <p className="mt-1 text-xs text-slate-500">Ready for Intelligence &amp; MCP</p>
        </div>
      </section>

      {/* Search Across Connected Tools */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">Search Authorized Workspace Tools</h2>
          <button
            type="button"
            onClick={() => onNavigate('tools')}
            className="text-xs font-medium text-blue-600 hover:underline"
          >
            Open Tool Catalogue
          </button>
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search across connected tools"
            value={toolSearch}
            onChange={(e) => setToolSearch(e.target.value)}
            placeholder="Search tools by name, connector, or capability (e.g. docs, github, http)..."
            className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          />
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {filteredTools.slice(0, 6).map((t) => (
            <button
              key={t.name}
              type="button"
              onClick={() => onNavigate('tools')}
              className="rounded-lg border border-slate-200 p-3 text-left hover:border-blue-300 hover:bg-slate-50/60"
            >
              <p className="font-mono text-xs font-semibold text-slate-900">{t.name}</p>
              <p className="mt-0.5 text-xs text-slate-600 line-clamp-1">{t.description}</p>
              <p className="mt-1 text-[11px] text-slate-500">
                {t.connectorKey} · {t.riskLevel === 'consequential' ? 'Approval Required' : 'Read-Only'}
              </p>
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="quick-actions-heading" className="space-y-4">
        <h2 id="quick-actions-heading" className="text-lg font-semibold text-slate-900">
          Platform Control Plane
        </h2>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[
            {
              id: 'models' as NavSection,
              icon: Bot,
              title: 'AI Models & Intelligence',
              desc: 'Configure Gemini, OpenAI, Anthropic, or custom HTTPS endpoints and run prompts.',
            },
            {
              id: 'connectors' as NavSection,
              icon: Blocks,
              title: 'Connected Apps & Marketplace',
              desc: 'Attach GitHub, Google Drive, Calendar, HTTP webhooks, and Workspace Knowledge.',
            },
            {
              id: 'mcp' as NavSection,
              icon: Network,
              title: 'MCP Gateway & Bridge',
              desc: 'Connect external AI clients over Streamable HTTP or bridge remote MCP servers.',
            },
            {
              id: 'tools' as NavSection,
              icon: Wrench,
              title: 'Tool Catalogue & Studio',
              desc: 'Manage tool permissions, review write approvals, and build custom REST tools.',
            },
            {
              id: 'workflows' as NavSection,
              icon: GitBranch,
              title: 'Workflows (MARCO-POLIT Flow)',
              desc: 'Orchestrate idempotent multi-step tool and AI pipelines.',
            },
            {
              id: 'vault' as NavSection,
              icon: KeyRound,
              title: 'MARCO-POLIT Vault',
              desc: 'Envelope-encrypt, rotate, and shred personal or shared workspace credentials.',
            },
            {
              id: 'workspaces' as NavSection,
              icon: Layers,
              title: 'Workspaces & Team Roles',
              desc: 'Create organization tenants, send invitations, and enforce 7-role RBAC.',
            },
            {
              id: 'billing' as NavSection,
              icon: CreditCard,
              title: 'Usage & Billing',
              desc: 'Manage independent workspace subscriptions, invoices, and team seats.',
            },
            {
              id: 'developer' as NavSection,
              icon: Activity,
              title: 'Developer API & Monitor',
              desc: 'Issue workspace PATs, inspect OpenAPI specs, and view latency percentiles.',
            },
          ].map((card) => {
            const Icon = card.icon;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => onNavigate(card.id)}
                className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-5 text-left hover:border-blue-300 hover:bg-slate-50/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 transition-colors"
              >
                <div className="flex items-start gap-3">
                  <Icon className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" aria-hidden="true" />
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">{card.title}</h3>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">{card.desc}</p>
                  </div>
                </div>
                <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
