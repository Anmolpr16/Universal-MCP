import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Blocks,
  Bot,
  Building2,
  ChevronRight,
  CreditCard,
  GitBranch,
  Home,
  KeyRound,
  Layers,
  LifeBuoy,
  LogOut,
  Menu,
  Network,
  ScrollText,
  Settings,
  ShieldCheck,
  Wrench,
  X,
} from 'lucide-react';
import { api, type AuthSessionPayload } from './api/client';
import { AccountView } from './components/AccountView';
import { AdminView } from './components/AdminView';
import { AuditView } from './components/AuditView';
import { AuthScreen } from './components/AuthScreen';
import { BillingView } from './components/BillingView';
import { ConnectorsView } from './components/ConnectorsView';
import { DeveloperMonitorView } from './components/DeveloperMonitorView';
import { HelpSupportView } from './components/HelpSupportView';
import { HomeDashboard } from './components/HomeDashboard';
import { McpView } from './components/McpView';
import { ModelsView } from './components/ModelsView';
import { SecurityView } from './components/SecurityView';
import { ToolsView } from './components/ToolsView';
import { VaultView } from './components/VaultView';
import { WorkflowsView } from './components/WorkflowsView';
import { WorkspacesView } from './components/WorkspacesView';
import type { NavSection, UserProfile, WorkspaceSummary } from './types';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Home Dashboard', icon: Home },
  { id: 'workspaces', label: 'My Workspaces', icon: Layers },
  { id: 'models', label: 'AI Models', icon: Bot },
  { id: 'connectors', label: 'Connected Apps', icon: Blocks },
  { id: 'mcp', label: 'MCP Connections', icon: Network },
  { id: 'tools', label: 'Tool Catalogue', icon: Wrench },
  { id: 'workflows', label: 'Workflows', icon: GitBranch },
  { id: 'vault', label: 'Credential Vault', icon: KeyRound },
  { id: 'security', label: 'Permissions & Security', icon: ShieldCheck },
  { id: 'audit', label: 'Activity & Audit', icon: ScrollText },
  { id: 'billing', label: 'Usage & Billing', icon: CreditCard },
  { id: 'developer', label: 'Developer & Monitor', icon: Activity },
  { id: 'admin', label: 'Organization Admin', icon: Building2 },
  { id: 'support', label: 'Help, Support & Status', icon: LifeBuoy },
  { id: 'account', label: 'Account Settings', icon: Settings },
];

export default function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceSummary | null>(null);
  const [section, setSection] = useState<NavSection>('home');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const applySessionPayload = useCallback((payload: AuthSessionPayload) => {
    setUser(payload.user);
    setWorkspaces(payload.workspaces);
    setActiveWorkspace(payload.activeWorkspace ?? payload.workspaces[0] ?? null);
  }, []);

  const refreshMe = useCallback(async () => {
    try {
      const payload = await api.getSession();
      if (payload.authenticated && payload.user) {
        applySessionPayload(payload);
      } else {
        setUser(null);
        setWorkspaces([]);
        setActiveWorkspace(null);
      }
    } catch {
      setUser(null);
      setWorkspaces([]);
      setActiveWorkspace(null);
    } finally {
      setBooting(false);
    }
  }, [applySessionPayload]);

  useEffect(() => {
    refreshMe();
  }, [refreshMe]);

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      // Clear local UI state regardless
    }
    setUser(null);
    setWorkspaces([]);
    setActiveWorkspace(null);
    setSection('home');
  }

  async function handleQuickSwitch(workspaceId: string) {
    try {
      const res = await api.switchWorkspace(workspaceId);
      setWorkspaces(res.workspaces);
      setActiveWorkspace(res.activeWorkspace);
    } catch {
      await refreshMe();
    }
  }

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600">
        Verifying authenticated session...
      </div>
    );
  }

  if (!user || !activeWorkspace) {
    return (
      <AuthScreen
        onAuthenticated={(payload) => {
          applySessionPayload(payload);
          setSection('home');
        }}
      />
    );
  }

  const currentNavLabel = NAV_ITEMS.find((i) => i.id === section)?.label ?? 'Home';

  const SidebarContent = (
    <div className="flex h-full flex-col justify-between bg-white border-r border-slate-200">
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 shrink-0">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900">
            MARCO-POLIT
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation menu"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="border-b border-slate-200 px-4 py-3 shrink-0">
          <label
            htmlFor="sidebar-workspace-select"
            className="block text-xs font-medium text-slate-500"
          >
            Active Workspace
          </label>
          <select
            id="sidebar-workspace-select"
            value={activeWorkspace.id}
            onChange={(e) => handleQuickSwitch(e.target.value)}
            className="mt-1.5 w-full min-h-[38px] rounded-lg border border-slate-200 bg-slate-50 pl-2.5 pr-7 py-1.5 text-xs font-semibold text-slate-900 text-ellipsis focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          >
            {workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name} ({ws.workspaceType})
              </option>
            ))}
          </select>
        </div>

        <nav aria-label="Primary workspace navigation" className="flex-1 overflow-y-auto p-3 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setMobileMenuOpen(false);
                }}
                aria-current={active ? 'page' : undefined}
                className={`flex w-full min-h-[38px] items-center gap-3 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-slate-200 p-4 space-y-3 shrink-0">
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-slate-900">{user.displayName}</p>
          <p className="truncate font-mono text-xs text-slate-500">{user.email}</p>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="flex w-full min-h-[38px] items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 lg:flex">
      <aside className="hidden lg:block lg:w-[260px] lg:shrink-0 lg:sticky lg:top-0 lg:h-screen">
        {SidebarContent}
      </aside>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="w-[260px] max-w-[85vw] h-full">{SidebarContent}</div>
          <button
            type="button"
            aria-label="Dismiss navigation drawer"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-slate-950/40"
          />
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
          <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 px-4 py-3 sm:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation menu"
                className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              >
                <Menu className="h-5 w-5" />
              </button>

              <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-xs sm:text-sm">
                <span className="truncate font-medium text-slate-500">{activeWorkspace.name}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                <span className="truncate font-semibold text-slate-900">{currentNavLabel}</span>
              </nav>
            </div>

            <button
              type="button"
              onClick={() => setSection(section === 'vault' ? 'workspaces' : 'vault')}
              className="min-h-[38px] rounded-lg bg-blue-600 px-3 sm:px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0"
            >
              {section === 'vault' ? (
                <span>
                  <span className="sm:hidden">Workspaces</span>
                  <span className="hidden sm:inline">My Workspaces</span>
                </span>
              ) : (
                <span>
                  <span className="sm:hidden">Vault</span>
                  <span className="hidden sm:inline">Credential Vault</span>
                </span>
              )}
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-8 sm:px-8">
          {section === 'home' && (
            <HomeDashboard
              user={user}
              activeWorkspace={activeWorkspace}
              workspaces={workspaces}
              onNavigate={setSection}
            />
          )}

          {section === 'workspaces' && (
            <WorkspacesView
              user={user}
              activeWorkspace={activeWorkspace}
              workspaces={workspaces}
              onWorkspacesUpdated={(nextList, nextActive) => {
                setWorkspaces(nextList);
                if (nextActive) setActiveWorkspace(nextActive);
              }}
            />
          )}

          {section === 'models' && <ModelsView activeWorkspace={activeWorkspace} />}

          {section === 'connectors' && <ConnectorsView activeWorkspace={activeWorkspace} />}

          {section === 'mcp' && <McpView activeWorkspace={activeWorkspace} />}

          {section === 'tools' && <ToolsView activeWorkspace={activeWorkspace} />}

          {section === 'workflows' && <WorkflowsView activeWorkspace={activeWorkspace} />}

          {section === 'vault' && (
            <VaultView
              user={user}
              activeWorkspace={activeWorkspace}
              onVaultChanged={refreshMe}
            />
          )}

          {section === 'security' && (
            <SecurityView
              activeWorkspace={activeWorkspace}
              onSessionRevokedCurrent={() => {
                setUser(null);
                setWorkspaces([]);
                setActiveWorkspace(null);
              }}
            />
          )}

          {section === 'audit' && <AuditView activeWorkspace={activeWorkspace} />}

          {section === 'billing' && <BillingView activeWorkspace={activeWorkspace} />}

          {section === 'developer' && <DeveloperMonitorView activeWorkspace={activeWorkspace} />}

          {section === 'admin' && <AdminView activeWorkspace={activeWorkspace} />}

          {section === 'support' && <HelpSupportView activeWorkspace={activeWorkspace} />}

          {section === 'account' && (
            <AccountView
              user={user}
              onProfileUpdated={(updatedUser) => setUser(updatedUser)}
              onAccountDeleted={() => {
                setUser(null);
                setWorkspaces([]);
                setActiveWorkspace(null);
                setSection('home');
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}
