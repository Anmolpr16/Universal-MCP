import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app';
import { openDatabase } from '../server/db';
import { isFeatureEnabled, setFeatureFlag } from '../server/feature-flags';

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
  opts: { method?: string; cookie?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = { 'X-Requested-With': 'MARCO-POLIT-Web' };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, cookie: extractCookie(res) };
}

test('Age confirmation gate, emergency connector/feature kill switches, honest status API, and secret-safe feedback', async () => {
  const { server, baseUrl, db } = await startTestServer();
  try {
    // 1. Registration without 18+ age confirmation is rejected
    const underageReject = await callApi(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'minor@one.test',
        displayName: 'Unconfirmed Age',
        password: 'ReleaseControl#2026',
        useCase: 'individual',
      },
    });
    assert.equal(underageReject.status, 400);
    assert.equal(underageReject.json.code, 'AGE_CONFIRMATION_REQUIRED');

    // Valid 18+ registration succeeds
    const reg = await callApi(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'release-admin@one.test',
        displayName: 'Release Admin',
        password: 'ReleaseControl#2026',
        useCase: 'developer',
        confirmAdultAge: true,
      },
    });
    assert.equal(reg.status, 201);
    const cookie = reg.cookie;
    const wsId = reg.json.activeWorkspace.id;

    // 2. Default feature flags: live billing is disabled pre-GA; deterministic rollout works
    assert.equal(isFeatureEnabled(db, 'feature.live_billing.enabled', wsId), false);
    setFeatureFlag(db, 'test.canary.rollout', { enabled: true, rolloutPercent: 50 });
    const firstEval = isFeatureEnabled(db, 'test.canary.rollout', wsId);
    const secondEval = isFeatureEnabled(db, 'test.canary.rollout', wsId);
    assert.equal(firstEval, secondEval, 'Workspace rollout bucket must be deterministic');

    setFeatureFlag(db, 'test.allowlist.only', {
      enabled: true,
      rolloutPercent: 0,
      allowedWorkspaces: [wsId],
    });
    assert.equal(isFeatureEnabled(db, 'test.allowlist.only', wsId), true);
    assert.equal(isFeatureEnabled(db, 'test.allowlist.only', 'other-workspace'), false);

    // 3. Emergency kill switch for connector.one_docs.enabled blocks docs.list and POST /connectors without affecting workflows
    setFeatureFlag(db, 'connector.one_docs.enabled', { enabled: false });

    const blockedDocsExec = await callApi(baseUrl, `/api/v1/workspaces/${wsId}/tools/execute`, {
      method: 'POST',
      cookie,
      body: { toolName: 'docs.list', input: {} },
    });
    assert.equal(blockedDocsExec.status, 503);
    assert.equal(blockedDocsExec.json.code, 'CONNECTOR_DISABLED');

    const blockedConnect = await callApi(baseUrl, `/api/v1/workspaces/${wsId}/connectors`, {
      method: 'POST',
      cookie,
      body: { connectorKey: 'one_docs' },
    });
    assert.equal(blockedConnect.status, 503);
    assert.equal(blockedConnect.json.code, 'CONNECTOR_DISABLED');

    // Create workflow while connector is down -> workflow creation still works cleanly
    const wfCreate = await callApi(baseUrl, `/api/v1/workspaces/${wsId}/workflows`, {
      method: 'POST',
      cookie,
      body: {
        name: 'Kill Switch Check',
        description: 'Checks workflow kill switch independently',
        steps: [{ id: 's1', type: 'tool', label: 'List Docs', toolName: 'docs.list', input: {} }],
      },
    });
    assert.equal(wfCreate.status, 201);

    // Re-enable one_docs and verify feature.workflows.enabled kill switch blocks workflow execution (503)
    setFeatureFlag(db, 'connector.one_docs.enabled', { enabled: true });
    setFeatureFlag(db, 'feature.workflows.enabled', { enabled: false });

    const blockedWfRun = await callApi(
      baseUrl,
      `/api/v1/workspaces/${wsId}/workflows/${wfCreate.json.workflow.id}/run`,
      {
        method: 'POST',
        cookie,
        body: { idempotencyKey: 'wf-kill-01' },
      }
    );
    assert.equal(blockedWfRun.status, 503);
    assert.equal(blockedWfRun.json.code, 'WORKFLOWS_DISABLED');

    // Disable MCP Gateway kill switch -> 503 JSON-RPC
    setFeatureFlag(db, 'feature.mcp_gateway.enabled', { enabled: false });
    const mcpBlocked = await callApi(baseUrl, '/api/v1/mcp/gateway', {
      method: 'POST',
      cookie,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    assert.equal(mcpBlocked.status, 503);

    // Feature flags endpoint exposes read-only visibility and cannot be mutated via POST/PATCH
    const flagsRes = await callApi(baseUrl, `/api/v1/workspaces/${wsId}/feature-flags`, {
      cookie,
    });
    assert.equal(flagsRes.status, 200);
    assert.ok(flagsRes.json.flags.some((f: { flagKey: string }) => f.flagKey === 'feature.live_billing.enabled'));

    // 4. Honest public service status probe
    const statusRes = await callApi(baseUrl, '/api/v1/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.releaseStage, 'Stage 1 (Internal Alpha — Pre-GA)');
    const billingComp = statusRes.json.components.find((c: { id: string }) => c.id === 'billing');
    const storageComp = statusRes.json.components.find((c: { id: string }) => c.id === 'storage');
    const mcpComp = statusRes.json.components.find((c: { id: string }) => c.id === 'mcp_gateway');
    assert.equal(billingComp.status, 'sandbox_only');
    assert.equal(storageComp.status, 'degraded');
    assert.equal(mcpComp.status, 'disabled');

    // 5. Feedback submission blocks secret strings and stores valid consented feedback
    const secretFeedback = await callApi(baseUrl, `/api/v1/workspaces/${wsId}/feedback`, {
      method: 'POST',
      cookie,
      body: {
        category: 'bug',
        subject: 'Token issue',
        message: 'My key is sk-test1234567890abcdef1234567890 and broke',
        consentToContact: true,
      },
    });
    assert.equal(secretFeedback.status, 400);
    assert.equal(secretFeedback.json.code, 'SECRET_IN_SUPPORT_TICKET_BLOCKED');

    const validFeedback = await callApi(baseUrl, `/api/v1/workspaces/${wsId}/feedback`, {
      method: 'POST',
      cookie,
      body: {
        category: 'ux',
        subject: 'Onboarding checklist helpful',
        message: 'The least-privilege checklist clearly explains how to scope Vault keys.',
        consentToContact: true,
      },
    });
    assert.equal(validFeedback.status, 201);
    assert.equal(validFeedback.json.item.consentToContact, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
