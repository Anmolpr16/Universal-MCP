import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app';
import { openDatabase } from '../server/db';

async function startTestServer() {
  const db = openDatabase(':memory:');
  const app = createApp(db);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Bind failed');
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

test('Incident response emergency controls, operator verification, account suspension, and traffic restriction', async () => {
  const { server, baseUrl, db } = await startTestServer();
  try {
    // 1. Register test user (ordinary user)
    const reg = await callApi(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'operator-candidate@one.test',
        displayName: 'Operator Candidate',
        password: 'EmergencyControl#2026',
        useCase: 'developer',
        confirmAdultAge: true,
      },
    });
    assert.equal(reg.status, 201);
    const cookie = reg.cookie;
    const wsId = reg.json.activeWorkspace.id;
    const userId = reg.json.user.id;

    // 2. Ordinary user trying to hit operator emergency endpoint gets 403
    const unauthorizedAction = await callApi(baseUrl, '/api/v1/operator/emergency/toggle-flag', {
      method: 'POST',
      cookie,
      body: { flagKey: 'feature.maintenance_mode.enabled', enabled: true, reason: 'unauthorized test' },
    });
    assert.equal(unauthorizedAction.status, 403);
    assert.equal(unauthorizedAction.json.code, 'OPERATOR_AUTH_REQUIRED');

    // 3. Claim platform operator access via first-run bootstrap
    const bootstrapRes = await callApi(baseUrl, '/api/v1/operator/bootstrap', {
      method: 'POST',
      cookie,
      body: { passcode: 'EmergencyOperator#2026' },
    });
    assert.equal(bootstrapRes.status, 201);
    assert.equal(bootstrapRes.json.isOperatorSession, true);

    // 4. Now operator can toggle maintenance mode or feature flags
    const toggleMaintenance = await callApi(baseUrl, '/api/v1/operator/emergency/toggle-flag', {
      method: 'POST',
      cookie,
      body: {
        flagKey: 'feature.maintenance_mode.enabled',
        enabled: true,
        reason: 'Incident response drill',
      },
    });
    assert.equal(toggleMaintenance.status, 200);
    assert.equal(toggleMaintenance.json.enabled, true);

    // State mutating request during maintenance mode returns 503
    const maintenanceWrite = await callApi(baseUrl, `/api/v1/workspaces/${wsId}/docs`, {
      method: 'POST',
      cookie,
      body: { title: 'Emergency doc', content: 'Blocked by maintenance' },
    });
    assert.equal(maintenanceWrite.status, 503);
    assert.equal(maintenanceWrite.json.code, 'MAINTENANCE_MODE_ACTIVE');

    // Restore maintenance mode to normal for subsequent tests
    const restoreMaintenance = await callApi(baseUrl, '/api/v1/operator/emergency/toggle-flag', {
      method: 'POST',
      cookie,
      body: {
        flagKey: 'feature.maintenance_mode.enabled',
        enabled: false,
        reason: 'Drill complete',
      },
    });
    assert.equal(restoreMaintenance.status, 200);
    assert.equal(restoreMaintenance.json.enabled, false);

    // 5. Register a second user (compromised account) and suspend them
    const reg2 = await callApi(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'compromised-user@one.test',
        displayName: 'Compromised User',
        password: 'CompromisedPassword#2026',
        useCase: 'individual',
        confirmAdultAge: true,
      },
    });
    assert.equal(reg2.status, 201);
    const targetUserId = reg2.json.user.id;
    const targetCookie = reg2.cookie;

    // Suspend target user account via operator emergency action
    const suspendRes = await callApi(baseUrl, '/api/v1/operator/emergency/suspend-user', {
      method: 'POST',
      cookie,
      body: { targetUserId, reason: 'Account takeover suspected' },
    });
    assert.equal(suspendRes.status, 200);
    assert.equal(suspendRes.json.suspended, true);

    // Suspended user's session is immediately rejected (401 invalid or 403 suspended)
    const suspendedMe = await callApi(baseUrl, '/api/v1/auth/me', {
      cookie: targetCookie,
    });
    assert.ok([401, 403].includes(suspendedMe.status));

    // 6. Traffic restriction check
    const restrictRes = await callApi(baseUrl, '/api/v1/operator/emergency/traffic-restrict', {
      method: 'POST',
      cookie,
      body: { targetType: 'ip', targetValue: '203.0.113.55', reason: 'DDoS attack mitigation' },
    });
    assert.equal(restrictRes.status, 201);

    // Fetching API with X-Forwarded-For: 203.0.113.55 should be blocked with 403 TRAFFIC_RESTRICTED
    const blockedTrafficRes = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { 'X-Forwarded-For': '203.0.113.55' },
    });
    assert.equal(blockedTrafficRes.status, 403);
    const blockedJson = await blockedTrafficRes.json();
    assert.equal(blockedJson.code, 'TRAFFIC_RESTRICTED');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
