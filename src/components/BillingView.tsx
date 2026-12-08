import { useCallback, useEffect, useState } from 'react';
import { CreditCard, UserMinus, UserPlus } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { BillingSummaryPayload, WorkspaceMember, WorkspaceSummary } from '../types';

interface BillingViewProps {
  activeWorkspace: WorkspaceSummary;
}

function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function BillingView({ activeWorkspace }: BillingViewProps) {
  const [billing, setBilling] = useState<BillingSummaryPayload | null>(null);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [selectedSeats, setSelectedSeats] = useState<number>(5);
  const [busyPlan, setBusyPlan] = useState<string | null>(null);

  const canManage = ['personal_owner', 'workspace_owner', 'billing_admin'].includes(
    activeWorkspace.role
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [billRes, memRes] = await Promise.all([
        api.getBilling(activeWorkspace.id),
        api.getMembers(activeWorkspace.id),
      ]);
      setBilling(billRes);
      setMembers(memRes.members);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load billing state.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace.id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleCheckoutAndVerify(planCode: 'free' | 'plus' | 'team' | 'enterprise') {
    setBusyPlan(planCode);
    setError(null);
    setFeedback(null);
    try {
      const seats = planCode === 'team' || planCode === 'enterprise' ? selectedSeats : 1;
      const idempotencyKey = `chk_${activeWorkspace.id}_${planCode}_${Date.now()}`;
      const checkout = await api.createCheckout(activeWorkspace.id, {
        planCode,
        seats,
        idempotencyKey,
      });

      // Settle via HMAC-signed webhook verification route in sandbox environment
      await api.sandboxCompleteBilling(activeWorkspace.id, {
        eventType: planCode === 'free' ? 'subscription.downgraded' : 'subscription.upgraded',
        planCode,
        purchasedSeats: checkout.purchasedSeats,
        invoiceId: checkout.invoice.id,
      });

      setFeedback(
        `Verified webhook settled plan '${planCode}' (${checkout.purchasedSeats} seat(s)) for ${activeWorkspace.name}.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Billing checkout failed.');
    } finally {
      setBusyPlan(null);
    }
  }

  async function handleAllocateSeat(userId: string) {
    setError(null);
    try {
      await api.allocateSeat(activeWorkspace.id, userId);
      setFeedback('Seat allocated inside transaction.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to allocate seat.');
    }
  }

  async function handleReleaseSeat(userId: string) {
    setError(null);
    try {
      await api.releaseSeat(activeWorkspace.id, userId);
      setFeedback('Seat released.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to release seat.');
    }
  }

  if (loading) {
    return <div className="p-6 text-sm text-slate-500">Loading workspace subscription and billing ledger...</div>;
  }

  const sub = billing?.subscription ?? null;
  const seatedUserIds = new Set((billing?.seats ?? []).map((s) => s.userId));
  const toolUsage = billing?.usage.find((u) => u.eventType === 'tool_execution')?.units ?? 0;
  const modelUsage = billing?.usage.find((u) => u.eventType === 'model_call')?.units ?? 0;

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Usage &amp; Billing</h1>
        <p className="mt-1 text-sm text-slate-600">
          Subscriptions, monthly quotas, invoices, and seat allocations are isolated independently
          per workspace ({activeWorkspace.name}).
        </p>
      </div>

      {!billing?.liveBillingEnabled && (
        <div className="rounded-xl border border-amber-300 bg-amber-50/70 px-4 py-3 text-xs text-amber-950">
          <strong>Pre-GA Sandbox Billing Mode:</strong> Live customer payment processing (Stripe /
          Razorpay) is currently disabled. Plan switches below test the idempotent checkout ledger,
          atomic seat enforcement, and HMAC-verified webhook pipeline without charging real money.
        </div>
      )}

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

      {/* Active Subscription Summary */}
      {sub && (
        <section className="grid gap-4 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <p className="text-xs font-medium text-slate-500">Current Plan</p>
            <p className="mt-1.5 text-xl font-bold text-slate-900">{sub.planName}</p>
            <p className="mt-1 text-xs text-slate-600">
              Status:{' '}
              <span
                className={
                  sub.status === 'active'
                    ? 'font-medium text-emerald-700'
                    : 'font-medium text-amber-700'
                }
              >
                {sub.status}
              </span>
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <p className="text-xs font-medium text-slate-500">Purchased Seats Used</p>
            <p className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-slate-900">
              {billing?.seats.length ?? 0} / {sub.purchasedSeats}
            </p>
            <p className="mt-1 text-xs text-slate-500">Atomic seat enforcement</p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <p className="text-xs font-medium text-slate-500">Monthly Tool Runs</p>
            <p className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-slate-900">
              {toolUsage} / {sub.maxToolExecutionsMonthly.toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-slate-500">Enforced before tool execution</p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <p className="text-xs font-medium text-slate-500">Model Router Calls</p>
            <p className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-slate-900">
              {modelUsage}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Period ends {new Date(sub.currentPeriodEnd).toLocaleDateString()}
            </p>
          </div>
        </section>
      )}

      {/* Plans Comparison */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">Plan Tiers &amp; Limits</h2>
          {activeWorkspace.workspaceType === 'organization' && canManage && (
            <div className="flex items-center gap-2 text-xs">
              <label htmlFor="team-seat-count" className="font-medium text-slate-700">
                Team Seats for Upgrade:
              </label>
              <input
                id="team-seat-count"
                type="number"
                min={5}
                max={250}
                value={selectedSeats}
                onChange={(e) => setSelectedSeats(Math.max(5, Number(e.target.value) || 5))}
                className="w-20 min-h-[34px] rounded-lg border border-slate-300 px-2 font-mono text-xs"
              />
            </div>
          )}
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {(billing?.plans ?? []).map((plan) => {
            const isCurrent = sub?.planCode === plan.code;
            const incompatible =
              activeWorkspace.workspaceType === 'personal' && plan.plan_type === 'team';

            return (
              <article
                key={plan.code}
                className={`flex flex-col justify-between rounded-xl border p-5 bg-white ${
                  isCurrent ? 'border-blue-600' : 'border-slate-200'
                }`}
              >
                <div>
                  <h3 className="text-base font-bold text-slate-900">{plan.name}</h3>
                  <p className="mt-0.5 text-xs text-slate-500">{plan.audience}</p>
                  <p className="mt-3 font-mono text-2xl font-bold tabular-nums text-slate-900">
                    {formatUsd(plan.monthly_price_cents)}
                    <span className="text-xs font-normal text-slate-500">
                      {' '}
                      {plan.commercialTerms?.currency ?? 'USD'} / mo
                    </span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    Annual: {plan.commercialTerms?.annualPricing ?? 'Not enabled'}
                  </p>
                  <dl className="mt-4 space-y-1.5 border-t border-slate-100 pt-3 text-xs text-slate-600">
                    <div className="flex justify-between">
                      <dt>Included Seats</dt>
                      <dd className="font-mono tabular-nums text-slate-900">{plan.included_seats}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Monthly Tool Runs</dt>
                      <dd className="font-mono tabular-nums text-slate-900">
                        {plan.max_tool_executions_monthly.toLocaleString()}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Connected Apps</dt>
                      <dd className="font-mono tabular-nums text-slate-900">{plan.max_connected_apps}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>MCP Sessions</dt>
                      <dd className="font-mono tabular-nums text-slate-900">{plan.max_mcp_sessions}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Storage Allowance</dt>
                      <dd className="font-mono tabular-nums text-slate-900">{plan.max_storage_mb} MB</dd>
                    </div>
                  </dl>
                  {plan.commercialTerms && (
                    <div className="mt-3 space-y-1 border-t border-slate-100 pt-2.5 text-[11px] leading-relaxed text-slate-500">
                      <p><strong className="text-slate-700">AI Keys:</strong> {plan.commercialTerms.aiProvidersPolicy}</p>
                      <p><strong className="text-slate-700">Support:</strong> {plan.commercialTerms.supportLevel}</p>
                      <p><strong className="text-slate-700">Taxes:</strong> {plan.commercialTerms.taxesPolicy}</p>
                      <p><strong className="text-slate-700">Overage:</strong> {plan.commercialTerms.overagePolicy}</p>
                      <p><strong className="text-slate-700">Cancellation:</strong> {plan.commercialTerms.cancellationPolicy}</p>
                    </div>
                  )}
                </div>

                <div className="mt-5">
                  <button
                    type="button"
                    disabled={!canManage || isCurrent || incompatible || busyPlan === plan.code}
                    onClick={() => handleCheckoutAndVerify(plan.code)}
                    className={`flex w-full min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                      isCurrent
                        ? 'bg-slate-100 text-slate-600'
                        : incompatible
                        ? 'bg-slate-50 text-slate-400'
                        : 'bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60'
                    }`}
                  >
                    <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {isCurrent
                        ? 'Current Plan'
                        : incompatible
                        ? 'Requires Org Workspace'
                        : busyPlan === plan.code
                        ? 'Verifying...'
                        : `Select ${plan.name}`}
                    </span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Seat Allocations */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Workspace Seat Allocations</h2>
          <div className="space-y-2">
            {members.map((m) => {
              const seated = seatedUserIds.has(m.userId);
              return (
                <div
                  key={m.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{m.displayName}</p>
                    <p className="text-xs text-slate-500 truncate">
                      {m.email} ·{' '}
                      <span className={seated ? 'font-medium text-emerald-700' : 'text-slate-500'}>
                        {seated ? 'Seat Allocated' : 'Unseated'}
                      </span>
                    </p>
                  </div>
                  {canManage && (
                    <div>
                      {seated ? (
                        <button
                          type="button"
                          onClick={() => handleReleaseSeat(m.userId)}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Release Seat</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleAllocateSeat(m.userId)}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
                        >
                          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Allocate Seat</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Invoices */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Invoice History</h2>
          {(billing?.invoices.length ?? 0) === 0 ? (
            <p className="text-sm text-slate-500">No invoices generated for this workspace yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Plan</th>
                    <th className="py-2 pr-3">Amount</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {billing?.invoices.map((inv) => (
                    <tr key={inv.id}>
                      <td className="py-2 pr-3 font-sans font-medium text-slate-900">{inv.planCode}</td>
                      <td className="py-2 pr-3">{formatUsd(inv.amountCents)}</td>
                      <td className="py-2 pr-3 font-sans">
                        <span
                          className={
                            inv.status === 'paid'
                              ? 'text-emerald-700 font-medium'
                              : 'text-amber-700 font-medium'
                          }
                        >
                          {inv.status}
                        </span>
                      </td>
                      <td className="py-2 text-slate-500">
                        {new Date(inv.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
