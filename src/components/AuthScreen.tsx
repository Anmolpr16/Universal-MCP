import { useState, type FormEvent } from 'react';
import { ArrowRight, KeyRound, Layers, Lock, ShieldCheck } from 'lucide-react';
import { api, ApiError, type AuthSessionPayload } from '../api/client';
import type { WorkspaceUseCase } from '../types';

interface AuthScreenProps {
  onAuthenticated: (payload: AuthSessionPayload) => void;
}

const USE_CASE_OPTIONS: Array<{ value: WorkspaceUseCase; label: string }> = [
  { value: 'individual', label: 'Individual productivity & files' },
  { value: 'developer', label: 'Developer (repositories, APIs, databases)' },
  { value: 'designer', label: 'Designer (UI/UX workflows & assets)' },
  { value: 'creator', label: 'Creator & editor (media & publishing)' },
  { value: 'manager', label: 'Manager (projects, meetings & approvals)' },
  { value: 'freelancer', label: 'Freelancer (clients, proposals & billing)' },
  { value: 'business', label: 'Business operations & CRM' },
  { value: 'enterprise', label: 'Enterprise governance & compliance' },
];

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [useCase, setUseCase] = useState<WorkspaceUseCase>('individual');
  const [confirmAdultAge, setConfirmAdultAge] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [sandboxTenants, setSandboxTenants] = useState<
    Array<{ email: string; displayName: string; password: string }>
  >([]);
  const [seeding, setSeeding] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === 'register' && !confirmAdultAge) {
      setError('You must confirm you are at least 18 years old to create an account.');
      return;
    }
    setBusy(true);
    try {
      const payload =
        mode === 'register'
          ? await api.register({ email, displayName, password, useCase, confirmAdultAge })
          : await api.login({ email, password });
      setPassword('');
      onAuthenticated(payload);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in right now.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSeedSandbox() {
    setError(null);
    setSeeding(true);
    try {
      const res = await api.seedSandboxTenants();
      setSandboxTenants(res.tenants);
      setMode('login');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sandbox initialization unavailable.');
    } finally {
      setSeeding(false);
    }
  }

  async function handleQuickSandboxLogin(tenant: { email: string; password: string }) {
    setError(null);
    setBusy(true);
    try {
      const payload = await api.login({ email: tenant.email, password: tenant.password });
      onAuthenticated(payload);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sandbox sign-in failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col justify-between">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-4">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            MARCO-POLIT
          </span>
          <nav className="hidden sm:flex items-center gap-6 text-sm font-medium text-slate-600">
            <span className="whitespace-nowrap shrink-0">Multi-Tenant Control Plane</span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="whitespace-nowrap shrink-0">Envelope Vault</span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="whitespace-nowrap shrink-0">MCP Gateway &amp; Tools</span>
          </nav>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setMode(mode === 'login' ? 'register' : 'login');
            }}
            className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0"
          >
            {mode === 'login' ? 'Create Account' : 'Sign In'}
          </button>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-6xl flex-1 items-center gap-12 px-6 py-12 lg:grid-cols-12">
        <div className="lg:col-span-6 space-y-6">
          <p className="text-xs font-medium tracking-wide text-blue-600">
            Universal AI Connectivity &amp; Digital Work Platform
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl [text-wrap:balance]">
            One controlled platform for your models, tools, and workspaces.
          </h1>
          <p className="max-w-xl text-base leading-relaxed text-slate-600">
            Connect AI models, applications, and compatible MCP servers behind strict tenant
            isolation, envelope-encrypted credentials, and role-based permissions.
          </p>

          <div className="divide-y divide-slate-200 border-t border-b border-slate-200 bg-white rounded-xl border">
            <div className="flex items-start gap-4 p-4">
              <Layers className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Isolated Personal &amp; Organization Workspaces
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Every request verifies database membership and role permissions before touching
                  tenant records.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4 p-4">
              <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  MARCO-POLIT Vault Envelope Encryption
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Credentials are encrypted server-side with AES-256-GCM and wrapped per-secret
                  data keys. Plaintext values never return to the browser.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4 p-4">
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Immutable Audit History &amp; Session Control
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Rotate active session tokens, revoke compromised sessions, and inspect scrubbed
                  workspace audit logs.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 mb-6">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`flex-1 min-h-[40px] rounded-md px-3 py-1.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`flex-1 min-h-[40px] rounded-md px-3 py-1.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  mode === 'register'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Create Account
              </button>
            </div>

            {error && (
              <div
                role="alert"
                className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
              >
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'register' && (
                <div>
                  <label
                    htmlFor="auth-display-name"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Full Name
                  </label>
                  <input
                    id="auth-display-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={80}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="mt-1.5 w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="block text-sm font-medium text-slate-700">
                  Work or Personal Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="mt-1.5 w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>

              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-sm font-medium text-slate-700"
                >
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? 'Min 10 chars, upper, lower & number' : 'Enter your password'}
                  className="mt-1.5 w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                {mode === 'register' && (
                  <p className="mt-1.5 text-xs text-slate-500">
                    Use at least 10 characters with uppercase, lowercase, and numeric characters.
                  </p>
                )}
              </div>

              {mode === 'register' && (
                <>
                  <div>
                    <label
                      htmlFor="auth-use-case"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Primary Workspace Use Case
                    </label>
                    <select
                      id="auth-use-case"
                      value={useCase}
                      onChange={(e) => setUseCase(e.target.value as WorkspaceUseCase)}
                      className="mt-1.5 w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    >
                      {USE_CASE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex items-start gap-2.5 text-xs text-slate-600">
                    <input
                      id="auth-confirm-age"
                      type="checkbox"
                      checked={confirmAdultAge}
                      onChange={(e) => setConfirmAdultAge(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <span>
                      I confirm I am at least 18 years old and eligible to create an account under
                      MARCO-POLIT&apos;s pre-release Terms &amp; Privacy Notice.
                    </span>
                  </label>
                </>
              )}

              <button
                type="submit"
                disabled={busy}
                className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-60 whitespace-nowrap"
              >
                <Lock className="h-4 w-4" aria-hidden="true" />
                <span>
                  {busy
                    ? 'Authenticating...'
                    : mode === 'register'
                    ? 'Create Account & Personal Workspace'
                    : 'Sign In to MARCO-POLIT'}
                </span>
              </button>
            </form>

            <div className="mt-6 border-t border-slate-200 pt-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-slate-700">
                    Multi-Tenant Verification Sandbox
                  </p>
                  <p className="text-xs text-slate-500">
                    Seed two isolated evaluation tenants (Alice &amp; Bob) for testing.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSeedSandbox}
                  disabled={seeding}
                  className="min-h-[38px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0"
                >
                  {seeding ? 'Seeding...' : 'Load Sandbox Tenants'}
                </button>
              </div>

              {sandboxTenants.length > 0 && (
                <div className="mt-3 space-y-2">
                  {sandboxTenants.map((tenant) => (
                    <div
                      key={tenant.email}
                      className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-slate-800">
                          {tenant.displayName}
                        </p>
                        <p className="truncate font-mono text-xs text-slate-500">{tenant.email}</p>
                      </div>
                      <button
                        type="button"
                        aria-label={`Sign in as ${tenant.displayName}`}
                        onClick={() => handleQuickSandboxLogin(tenant)}
                        disabled={busy}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-md bg-white px-2.5 py-1 text-xs font-medium text-blue-600 border border-slate-200 hover:bg-blue-50 whitespace-nowrap shrink-0"
                      >
                        <span>Sign in</span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white px-6 py-4 text-center text-xs text-slate-500">
        MARCO-POLIT Platform (Stage 1 Internal Alpha) · BYO API Keys · Live Billing &amp; Public GA Pending ·{' '}
        <a href="/api/v1/status" target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
          Service Status JSON
        </a>
      </footer>
    </div>
  );
}
