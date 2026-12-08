import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../server/app';
import { signWebhookPayload } from '../server/billing';
import { openDatabase } from '../server/db';

async function startTestServer() {
  const db = openDatabase(':memory:');
  const app = createApp(db);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  return { server, baseUrl: `http://127.0.0.1:${addr.port}`, db };
}

function extractCookie(res: Response): string {
  const cookies = res.headers.getSetCookie?.() ?? [];
  for (const c of cookies) {
    if (c.startsWith('one_session=')) return c.split(';')[0];
  }
  const match = (res.headers.get('set-cookie') ?? '').match(/one_session=[^;]+/);
  return match ? match[0] : '';
}

async function callApi(
  baseUrl: string,
  path: string,
  opts: { method?: string; cookie?: string; headers?: Record<string, string>; body?: unknown } = {}
) {
  const headers: Record<string, string> = {
    'X-Requested-With': 'MARCO-POLIT-Web',
    ...(opts.headers ?? {}),
  };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, cookie: extractCookie(res) };
}

test('Independent multi-customer purchases, 50 concurrent checkouts, webhook replay/ordering, and concurrent seat races', async () => {
  const { server, baseUrl, db } = await startTestServer();
  try {
    // 1. Two independent customers purchase 'plus' concurrently without conflict
    const [u1, u2] = await Promise.all([
      callApi(baseUrl, '/api/v1/auth/register', {
        method: 'POST',
        body: {
          email: 'buyer1@one.test',
          displayName: 'Buyer One',
          password: 'BillingPass#2026',
          useCase: 'freelancer',
          confirmAdultAge: true,
        },
      }),
      callApi(baseUrl, '/api/v1/auth/register', {
        method: 'POST',
        body: {
          email: 'buyer2@one.test',
          displayName: 'Buyer Two',
          password: 'BillingPass#2026',
          useCase: 'creator',
          confirmAdultAge: true,
        },
      }),
    ]);

    assert.equal(u1.status, 201);
    assert.equal(u2.status, 201);
    const ws1 = u1.json.activeWorkspace.id;
    const ws2 = u2.json.activeWorkspace.id;

    const [chk1, chk2] = await Promise.all([
      callApi(baseUrl, `/api/v1/workspaces/${ws1}/billing/checkout`, {
        method: 'POST',
        cookie: u1.cookie,
        body: { planCode: 'plus', idempotencyKey: 'buyer1-plus-001' },
      }),
      callApi(baseUrl, `/api/v1/workspaces/${ws2}/billing/checkout`, {
        method: 'POST',
        cookie: u2.cookie,
        body: { planCode: 'plus', idempotencyKey: 'buyer2-plus-001' },
      }),
    ]);
    assert.equal(chk1.status, 201);
    assert.equal(chk2.status, 201);

    // Duplicate idempotency key does NOT double bill
    const dupChk1 = await callApi(baseUrl, `/api/v1/workspaces/${ws1}/billing/checkout`, {
      method: 'POST',
      cookie: u1.cookie,
      body: { planCode: 'plus', idempotencyKey: 'buyer1-plus-001' },
    });
    assert.equal(dupChk1.status, 200);
    assert.equal(dupChk1.json.idempotentReplay, true);
    assert.equal(dupChk1.json.invoice.id, chk1.json.invoice.id);

    // 2. Webhook signature verification, replay protection, out-of-order protection & grace period
    const bill1 = await callApi(baseUrl, `/api/v1/workspaces/${ws1}/billing`, { cookie: u1.cookie });
    const subId1 = bill1.json.subscription.providerSubscriptionId;

    const badWebhookPayload = JSON.stringify({
      provider: 'stripe_test',
      eventId: 'evt_bad_sig',
      eventType: 'subscription.upgraded',
      eventCreatedAt: new Date().toISOString(),
      workspaceId: ws1,
      providerSubscriptionId: subId1,
      planCode: 'plus',
      purchasedSeats: 1,
    });
    const invalidSigRes = await callApi(baseUrl, '/api/v1/billing/webhooks', {
      method: 'POST',
      headers: { 'x-one-signature': '00'.repeat(32) },
      body: badWebhookPayload,
    });
    assert.equal(invalidSigRes.status, 401);

    const tNewer = new Date(Date.now() + 10_000).toISOString();
    const upgradePayload = JSON.stringify({
      provider: 'stripe_test',
      eventId: 'evt_upgrade_1',
      eventType: 'subscription.upgraded',
      eventCreatedAt: tNewer,
      workspaceId: ws1,
      providerSubscriptionId: subId1,
      planCode: 'plus',
      purchasedSeats: 1,
      invoiceId: chk1.json.invoice.id,
    });
    const sigUpgrade = signWebhookPayload(upgradePayload);

    const wh1 = await callApi(baseUrl, '/api/v1/billing/webhooks', {
      method: 'POST',
      headers: { 'x-one-signature': sigUpgrade },
      body: upgradePayload,
    });
    assert.equal(wh1.status, 200);
    assert.equal(wh1.json.processed, true);

    // Replay same eventId -> ignored safely
    const whReplay = await callApi(baseUrl, '/api/v1/billing/webhooks', {
      method: 'POST',
      headers: { 'x-one-signature': sigUpgrade },
      body: upgradePayload,
    });
    assert.equal(whReplay.status, 200);
    assert.equal(whReplay.json.duplicate, true);

    // Stale out-of-order event older than tNewer -> ignored safely
    const stalePayload = JSON.stringify({
      provider: 'stripe_test',
      eventId: 'evt_stale_0',
      eventType: 'subscription.canceled',
      eventCreatedAt: new Date(Date.now() - 60_000).toISOString(),
      workspaceId: ws1,
      providerSubscriptionId: subId1,
    });
    const whStale = await callApi(baseUrl, '/api/v1/billing/webhooks', {
      method: 'POST',
      headers: { 'x-one-signature': signWebhookPayload(stalePayload) },
      body: stalePayload,
    });
    assert.equal(whStale.status, 200);
    assert.equal(whStale.json.staleOutOfOrder, true);

    // Payment failed enters grace_period without deleting data
    const failPayload = JSON.stringify({
      provider: 'stripe_test',
      eventId: 'evt_fail_2',
      eventType: 'payment.failed',
      eventCreatedAt: new Date(Date.now() + 20_000).toISOString(),
      workspaceId: ws1,
      providerSubscriptionId: subId1,
    });
    const whFail = await callApi(baseUrl, '/api/v1/billing/webhooks', {
      method: 'POST',
      headers: { 'x-one-signature': signWebhookPayload(failPayload) },
      body: failPayload,
    });
    assert.equal(whFail.status, 200);
    assert.equal(whFail.json.status, 'grace_period');

    // 3. Concurrent Seat Allocation Race on Organization Workspace
    const orgRes = await callApi(baseUrl, '/api/v1/workspaces', {
      method: 'POST',
      cookie: u1.cookie,
      body: { name: 'Team Race Org', workspaceType: 'organization', useCase: 'business' },
    });
    const orgId = orgRes.json.workspace.id;

    // Upgrade Org to Team with strictly 2 purchased seats (owner already holds seat 1, leaving 1 seat)
    const orgBill = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing`, {
      cookie: u1.cookie,
    });
    const orgSubId = orgBill.json.subscription.providerSubscriptionId;
    const teamUpgradePayload = JSON.stringify({
      provider: 'stripe_test',
      eventId: 'evt_team_seats_2',
      eventType: 'subscription.upgraded',
      eventCreatedAt: new Date(Date.now() + 5000).toISOString(),
      workspaceId: orgId,
      providerSubscriptionId: orgSubId,
      planCode: 'team',
      purchasedSeats: 2,
    });
    await callApi(baseUrl, '/api/v1/billing/webhooks', {
      method: 'POST',
      headers: { 'x-one-signature': signWebhookPayload(teamUpgradePayload) },
      body: teamUpgradePayload,
    });

    // Register & invite 3 members into Team Race Org
    const candidates = ['m1@one.test', 'm2@one.test', 'm3@one.test'];
    const memberUserIds: string[] = [];
    for (const email of candidates) {
      const mReg = await callApi(baseUrl, '/api/v1/auth/register', {
        method: 'POST',
        body: {
          email,
          displayName: email.split('@')[0],
          password: 'MemberPass#2026',
          useCase: 'developer',
          confirmAdultAge: true,
        },
      });
      memberUserIds.push(mReg.json.user.id);
      const inv = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/invitations`, {
        method: 'POST',
        cookie: u1.cookie,
        body: { email, role: 'member' },
      });
      await callApi(baseUrl, '/api/v1/invitations/accept', {
        method: 'POST',
        cookie: mReg.cookie,
        body: { inviteCode: inv.json.inviteCode },
      });
    }

    // Attempt 3 concurrent seat allocations when only 1 seat remains
    const seatRace = await Promise.all(
      memberUserIds.map((uid) =>
        callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing/seats/allocate`, {
          method: 'POST',
          cookie: u1.cookie,
          body: { userId: uid },
        })
      )
    );
    const createdSeats = seatRace.filter((r) => r.status === 201);
    const rejectedSeats = seatRace.filter((r) => r.status === 409);
    assert.equal(createdSeats.length, 1, 'Exactly one seat should be allocated');
    assert.equal(rejectedSeats.length, 2, 'Remaining concurrent requests must fail cleanly with 409');

    // 4. Simulated 50-customer concurrent checkout throughput sanity check (50 distinct client IPs)
    const batchUsers = await Promise.all(
      Array.from({ length: 50 }, (_, idx) =>
        callApi(baseUrl, '/api/v1/auth/register', {
          method: 'POST',
          headers: { 'X-Forwarded-For': `198.51.100.${idx + 1}` },
          body: {
            email: `concurrent-${idx}@one.test`,
            displayName: `Concurrent ${idx}`,
            password: 'ConcurrentPass#2026',
            useCase: 'individual',
            confirmAdultAge: true,
          },
        })
      )
    );
    assert.equal(
      batchUsers.filter((u) => u.status === 201).length,
      50,
      'All 50 distinct customers should register cleanly'
    );
    const concurrentCheckouts = await Promise.all(
      batchUsers.map((u, idx) =>
        callApi(baseUrl, `/api/v1/workspaces/${u.json.activeWorkspace.id}/billing/checkout`, {
          method: 'POST',
          cookie: u.cookie,
          headers: { 'X-Forwarded-For': `198.51.100.${idx + 1}` },
          body: {
            planCode: 'plus',
            idempotencyKey: `batch-${idx}-${crypto.randomUUID()}`,
          },
        })
      )
    );
    assert.equal(
      concurrentCheckouts.filter((r) => r.status === 201).length,
      50,
      'All 50 independent customer checkouts should succeed cleanly'
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('Full billing lifecycle (renewal, downgrade, cancellation, refund, dispute, seat release) and cross-tenant isolation', async () => {
  const { server, baseUrl, db } = await startTestServer();
  try {
    const regA = await callApi(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'billing-a@one.test',
        displayName: 'Billing Owner A',
        password: 'BillingLife#2026',
        useCase: 'business',
        confirmAdultAge: true,
      },
    });
    const regB = await callApi(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'billing-b@one.test',
        displayName: 'Billing Owner B',
        password: 'BillingLife#2026',
        useCase: 'individual',
        confirmAdultAge: true,
      },
    });
    assert.equal(regA.status, 201);
    assert.equal(regB.status, 201);

    // Create Org workspace for A
    const orgRes = await callApi(baseUrl, '/api/v1/workspaces', {
      method: 'POST',
      cookie: regA.cookie,
      body: { name: 'Billing Lifecycle Org', workspaceType: 'organization', useCase: 'business' },
    });
    const orgId = orgRes.json.workspace.id;

    // Cross-tenant B must be denied billing read, checkout, and seat allocation on A's workspace
    const crossRead = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing`, { cookie: regB.cookie });
    assert.equal(crossRead.status, 403);
    const crossCheckout = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing/checkout`, {
      method: 'POST',
      cookie: regB.cookie,
      body: { planCode: 'team', idempotencyKey: 'cross-tenant-chk' },
    });
    assert.equal(crossCheckout.status, 403);
    const crossSeat = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing/seats/allocate`, {
      method: 'POST',
      cookie: regB.cookie,
      body: { userId: regB.json.user.id },
    });
    assert.equal(crossSeat.status, 403);

    // 1. Checkout creates pending invoice BEFORE payment webhook settlement
    const chkTeam = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing/checkout`, {
      method: 'POST',
      cookie: regA.cookie,
      body: { planCode: 'team', seats: 5, idempotencyKey: 'life-team-001' },
    });
    assert.equal(chkTeam.status, 201);
    assert.equal(chkTeam.json.invoice.status, 'pending');

    const billBefore = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing`, { cookie: regA.cookie });
    assert.equal(billBefore.json.liveBillingEnabled, false);
    assert.ok(Array.isArray(billBefore.json.plans));
    assert.ok(billBefore.json.plans.every((p: { commercialTerms?: unknown }) => Boolean(p.commercialTerms)));
    const subId = billBefore.json.subscription.providerSubscriptionId;

    // Helper for sequential webhook timestamps
    let offsetMs = 10_000;
    const sendWebhook = async (
      eventType: string,
      extra: Record<string, unknown> = {}
    ) => {
      offsetMs += 5_000;
      const payload = JSON.stringify({
        provider: 'stripe_test',
        eventId: `evt_${eventType}_${offsetMs}`,
        eventType,
        eventCreatedAt: new Date(Date.now() + offsetMs).toISOString(),
        workspaceId: orgId,
        providerSubscriptionId: subId,
        ...extra,
      });
      return callApi(baseUrl, '/api/v1/billing/webhooks', {
        method: 'POST',
        headers: { 'x-one-signature': signWebhookPayload(payload) },
        body: payload,
      });
    };

    // 2. Payment succeeds -> active Team plan with 5 seats, invoice paid
    const paidRes = await sendWebhook('payment.succeeded', {
      planCode: 'team',
      purchasedSeats: 5,
      invoiceId: chkTeam.json.invoice.id,
    });
    assert.equal(paidRes.status, 200);
    assert.equal(paidRes.json.status, 'active');

    let billNow = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing`, { cookie: regA.cookie });
    assert.equal(billNow.json.subscription.planCode, 'team');
    assert.equal(billNow.json.invoices[0].status, 'paid');
    const firstPeriodEnd = billNow.json.subscription.currentPeriodEnd;

    // 3. Payment failure enters grace_period, then renewal (payment.succeeded) restores active & clears graceUntil
    const failRes = await sendWebhook('payment.failed');
    assert.equal(failRes.json.status, 'grace_period');
    const renewRes = await sendWebhook('payment.succeeded');
    assert.equal(renewRes.json.status, 'active');
    billNow = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing`, { cookie: regA.cookie });
    assert.equal(billNow.json.subscription.graceUntil, null);
    assert.ok(billNow.json.subscription.currentPeriodEnd >= firstPeriodEnd);

    // 4. Seat allocation + seat release frees capacity for another member
    const inviteAndAccept = async (email: string) => {
      const m = await callApi(baseUrl, '/api/v1/auth/register', {
        method: 'POST',
        body: { email, displayName: email, password: 'MemberPass#2026', useCase: 'developer', confirmAdultAge: true },
      });
      const inv = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/invitations`, {
        method: 'POST',
        cookie: regA.cookie,
        body: { email, role: 'member' },
      });
      await callApi(baseUrl, '/api/v1/invitations/accept', {
        method: 'POST',
        cookie: m.cookie,
        body: { inviteCode: inv.json.inviteCode },
      });
      return m.json.user.id as string;
    };

    // Downgrade to 2 purchased seats first, then allocate, release, re-allocate
    const downRes = await sendWebhook('subscription.downgraded', { planCode: 'team', purchasedSeats: 2 });
    assert.equal(downRes.json.status, 'active');

    const uid1 = await inviteAndAccept('seat-m1@one.test');
    const uid2 = await inviteAndAccept('seat-m2@one.test');

    const alloc1 = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing/seats/allocate`, {
      method: 'POST',
      cookie: regA.cookie,
      body: { userId: uid1 },
    });
    assert.equal(alloc1.status, 201);

    const alloc2Fail = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing/seats/allocate`, {
      method: 'POST',
      cookie: regA.cookie,
      body: { userId: uid2 },
    });
    assert.equal(alloc2Fail.status, 409);

    const release1 = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing/seats/${uid1}`, {
      method: 'DELETE',
      cookie: regA.cookie,
    });
    assert.equal(release1.status, 200);
    assert.equal(release1.json.released, true);

    const alloc2Ok = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing/seats/allocate`, {
      method: 'POST',
      cookie: regA.cookie,
      body: { userId: uid2 },
    });
    assert.equal(alloc2Ok.status, 201);

    // 5. Charge dispute marks subscription past_due and invoice disputed
    const disputeChk = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing/checkout`, {
      method: 'POST',
      cookie: regA.cookie,
      body: { planCode: 'team', seats: 2, idempotencyKey: 'life-dispute-002' },
    });
    const disputeRes = await sendWebhook('charge.disputed', { invoiceId: disputeChk.json.invoice.id });
    assert.equal(disputeRes.json.status, 'past_due');
    billNow = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing`, { cookie: regA.cookie });
    assert.equal(billNow.json.invoices[0].status, 'disputed');

    // 6. Cancellation updates status to canceled
    const cancelRes = await sendWebhook('subscription.canceled');
    assert.equal(cancelRes.json.status, 'canceled');

    // 7. Refund reverts plan to free / 1 seat and marks invoice refunded
    const refundChk = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing/checkout`, {
      method: 'POST',
      cookie: regA.cookie,
      body: { planCode: 'team', seats: 2, idempotencyKey: 'life-refund-003' },
    });
    const refundRes = await sendWebhook('charge.refunded', { invoiceId: refundChk.json.invoice.id });
    assert.equal(refundRes.json.status, 'canceled');
    billNow = await callApi(baseUrl, `/api/v1/workspaces/${orgId}/billing`, { cookie: regA.cookie });
    assert.equal(billNow.json.subscription.planCode, 'free');
    assert.equal(billNow.json.subscription.purchasedSeats, 1);
    assert.equal(billNow.json.invoices[0].status, 'refunded');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
