interface ModuleSpec {
  module: string;
  area: string;
  phase: string;
  status: 'Implemented & Tested' | 'PostgreSQL Blueprint Ready';
  description: string;
}

const MODULES: ModuleSpec[] = [
  {
    module: 'MARCO-POLIT Core & Workspace',
    area: 'My Workspaces & Account',
    phase: 'Phase 1',
    status: 'Implemented & Tested',
    description:
      'Account registration, scrypt password hashing, HttpOnly cookie sessions, personal and organization workspaces, and team invitations.',
  },
  {
    module: 'MARCO-POLIT Guard',
    area: 'Permissions & Security',
    phase: 'Phase 1',
    status: 'Implemented & Tested',
    description:
      'Server-side tenant resolution, 7-role RBAC policy engine, CSRF header/origin checks, session rotation, and SSRF egress guard.',
  },
  {
    module: 'MARCO-POLIT Vault',
    area: 'Credential Vault',
    phase: 'Phase 1',
    status: 'Implemented & Tested',
    description:
      'AES-256-GCM envelope encryption with per-secret DEKs, HKDF-derived KEKs, personal vs. shared scope isolation, rotation, and shredding.',
  },
  {
    module: 'MARCO-POLIT Logs',
    area: 'Activity & Audit History',
    phase: 'Phase 1',
    status: 'Implemented & Tested',
    description:
      'Append-only tenant-scoped audit trail with correlation IDs and automated secret redaction.',
  },
  {
    module: 'MARCO-POLIT Models, Router & Intelligence',
    area: 'AI Models',
    phase: 'Phase 2',
    status: 'Implemented & Tested',
    description:
      'Adapters for Gemini, OpenAI, Anthropic, and custom HTTPS endpoints with retries, per-provider circuit breakers, and Intelligence console.',
  },
  {
    module: 'MARCO-POLIT Connect, Tools, Studio & Marketplace',
    area: 'Connected Apps & Tool Catalogue',
    phase: 'Phase 3',
    status: 'Implemented & Tested',
    description:
      'Tier-transparent Marketplace, Workspace Knowledge docs, GitHub/HTTP/OAuth connectors, custom REST Studio, and write-approval queue.',
  },
  {
    module: 'MARCO-POLIT Gateway, Bridge & Flow',
    area: 'MCP Connections & Workflows',
    phase: 'Phase 4',
    status: 'Implemented & Tested',
    description:
      'Authenticated Streamable HTTP MCP server with tenant isolation, remote MCP Bridge discovery, and idempotent sequential workflows.',
  },
  {
    module: 'MARCO-POLIT Billing',
    area: 'Usage & Billing',
    phase: 'Phase 5',
    status: 'Implemented & Tested',
    description:
      'Independent workspace subscriptions, idempotent checkout, HMAC-verified webhook replay/ordering protection, and atomic seat allocation.',
  },
  {
    module: 'MARCO-POLIT API, Monitor & Admin',
    area: 'Developer Settings & Org Admin',
    phase: 'Phase 6–7',
    status: 'Implemented & Tested',
    description:
      'Workspace-scoped PAT tokens, OpenAPI 3.1 spec, live latency percentiles, workspace policies, and staged k6/Node load scripts.',
  },
  {
    module: 'Production PostgreSQL RLS Deployment',
    area: 'Infrastructure Migrations',
    phase: 'Deployment Artifact',
    status: 'PostgreSQL Blueprint Ready',
    description:
      'Complete PostgreSQL Row-Level Security SQL migrations (001 & 002) and k6 100k-user test profiles authored for cloud PostgreSQL/Redis rollout.',
  },
];

export function ModulesRoadmapView() {
  return (
    <div className="space-y-4">
      <div className="border-b border-slate-200 pb-4">
        <h2 className="text-lg font-bold tracking-tight text-slate-900">
          Platform Module Verification Status
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Every module reports its factual implementation state—local runtime uses SQLite while
          cloud PostgreSQL RLS migrations and k6 scripts are provided in the repository.
        </p>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
            <tr>
              <th className="px-4 py-3">Module</th>
              <th className="px-4 py-3">Surface</th>
              <th className="px-4 py-3">Verification State</th>
              <th className="px-4 py-3">Implemented Scope</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {MODULES.map((m) => (
              <tr key={m.module} className="hover:bg-slate-50/70">
                <td className="px-4 py-3 font-semibold text-slate-900 whitespace-nowrap">
                  {m.module}
                </td>
                <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">{m.area}</td>
                <td className="px-4 py-3 text-xs whitespace-nowrap">
                  <span
                    className={`font-medium ${
                      m.status === 'Implemented & Tested' ? 'text-emerald-700' : 'text-blue-700'
                    }`}
                  >
                    {m.status}
                  </span>
                  <span className="text-slate-400"> · </span>
                  <span className="text-slate-500">{m.phase}</span>
                </td>
                <td className="px-4 py-3 text-xs leading-relaxed text-slate-600">
                  {m.description}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
