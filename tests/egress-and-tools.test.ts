import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app';
import { executeWorkspaceTool } from '../server/connectors';
import { openDatabase } from '../server/db';
import { EgressBlockedError, validateOutboundUrl } from '../server/egress-guard';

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
  opts: { method?: string; cookie?: string; bearer?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = { 'X-Requested-With': 'MARCO-POLIT-Web' };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  return {
    status: res.status,
    json: text ? JSON.parse(text) : null,
    text,
    cookie: extractCookie(res),
  };
}

test('SSRF egress guard blocks loopback, private RFC1918, link-local metadata, IPv6 ULA, and plain HTTP', async () => {
  const blockedUrls = [
    'http://example.com/api',
    'https://127.0.0.1/admin',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.5/internal',
    'https://172.16.4.2/secret',
    'https://192.168.1.1/router',
    'https://[::1]/loopback',
    'https://localhost/health',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://user:pass@api.github.com/',
  ];

  for (const url of blockedUrls) {
    await assert.rejects(
      () => validateOutboundUrl(url, { skipDnsInUnitTest: true }),
      EgressBlockedError,
      `Expected URL to be blocked: ${url}`
    );
  }

  const ok = await validateOutboundUrl('https://api.github.com/repos/one/core', {
    skipDnsInUnitTest: true,
  });
  assert.equal(ok.hostname, 'api.github.com');
});

test('Tool execution approval gate, workflow idempotency, PAT workspace isolation, and RBAC enforcement', async () => {
  const { server, baseUrl, db } = await startTestServer();
  try {
    // Register Alice (Owner) and Bob (Other Tenant)
    const regA = await callApi(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'alice-tools@one.test',
        displayName: 'Alice Owner',
        password: 'StrongPassword#2026',
        useCase: 'developer',
        confirmAdultAge: true,
      },
    });
    assert.equal(regA.status, 201);
    const cookieA = regA.cookie;
    const wsAId = regA.json.activeWorkspace.id;

    const regB = await callApi(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'bob-tools@one.test',
        displayName: 'Bob Other',
        password: 'StrongPassword#2026',
        useCase: 'business',
        confirmAdultAge: true,
      },
    });
    assert.equal(regB.status, 201);
    const cookieB = regB.cookie;
    const wsBId = regB.json.activeWorkspace.id;

    // 1. Consequential write tool pauses with pending_approval and does NOT mutate docs yet
    const writeRes = await callApi(baseUrl, `/api/v1/workspaces/${wsAId}/tools/execute`, {
      method: 'POST',
      cookie: cookieA,
      body: {
        toolName: 'docs.write',
        input: { title: 'Production Secret Runbook', content: 'Verified only after approval' },
      },
    });
    assert.equal(writeRes.status, 202);
    assert.equal(writeRes.json.status, 'pending_approval');
    const approvalId = writeRes.json.approvalId;

    const docsBefore = await callApi(baseUrl, `/api/v1/workspaces/${wsAId}/docs`, {
      cookie: cookieA,
    });
    assert.equal(docsBefore.json.docs.length, 0, 'Doc must not exist before explicit approval');

    // 2. Cross-tenant Bob cannot approve Alice's request
    const bobApprove = await callApi(
      baseUrl,
      `/api/v1/workspaces/${wsAId}/approvals/${approvalId}/decide`,
      {
        method: 'POST',
        cookie: cookieB,
        body: { decision: 'approve' },
      }
    );
    assert.equal(bobApprove.status, 403);

    // 3. Alice approves and executes
    const aliceApprove = await callApi(
      baseUrl,
      `/api/v1/workspaces/${wsAId}/approvals/${approvalId}/decide`,
      {
        method: 'POST',
        cookie: cookieA,
        body: { decision: 'approve' },
      }
    );
    assert.equal(aliceApprove.status, 200);
    assert.equal(aliceApprove.json.execution.status, 'succeeded');

    const docsAfter = await callApi(baseUrl, `/api/v1/workspaces/${wsAId}/docs`, {
      cookie: cookieA,
    });
    assert.equal(docsAfter.json.docs.length, 1);
    assert.equal(docsAfter.json.docs[0].title, 'Production Secret Runbook');

    // Bob's workspace docs remain empty
    const bobDocs = await callApi(baseUrl, `/api/v1/workspaces/${wsBId}/docs`, {
      cookie: cookieB,
    });
    assert.equal(bobDocs.json.docs.length, 0);

    // 4. Workflow idempotency key prevents duplicate execution
    const wfCreate = await callApi(baseUrl, `/api/v1/workspaces/${wsAId}/workflows`, {
      method: 'POST',
      cookie: cookieA,
      body: {
        name: 'List Docs Workflow',
        description: 'Reads workspace documents',
        steps: [{ id: 's1', type: 'tool', label: 'List Docs', toolName: 'docs.list', input: {} }],
      },
    });
    assert.equal(wfCreate.status, 201);
    const wfId = wfCreate.json.workflow.id;

    const run1 = await callApi(baseUrl, `/api/v1/workspaces/${wsAId}/workflows/${wfId}/run`, {
      method: 'POST',
      cookie: cookieA,
      body: { idempotencyKey: 'idem-key-001' },
    });
    assert.equal(run1.status, 200);
    assert.equal(run1.json.idempotentReplay, false);

    const run2 = await callApi(baseUrl, `/api/v1/workspaces/${wsAId}/workflows/${wfId}/run`, {
      method: 'POST',
      cookie: cookieA,
      body: { idempotencyKey: 'idem-key-001' },
    });
    assert.equal(run2.status, 200);
    assert.equal(run2.json.idempotentReplay, true);
    assert.equal(run2.json.run.id, run1.json.run.id);

    // 5. Scoped PAT isolation across workspaces
    const patRes = await callApi(baseUrl, `/api/v1/workspaces/${wsAId}/api-keys`, {
      method: 'POST',
      cookie: cookieA,
      body: { name: 'Workspace A CLI', scopes: ['mcp:use', 'tools:execute'] },
    });
    assert.equal(patRes.status, 201);
    const patA = patRes.json.plaintextToken as string;
    assert.ok(patA.startsWith('one_pat_'));

    const patReadA = await callApi(baseUrl, `/api/v1/workspaces/${wsAId}/tools`, { bearer: patA });
    assert.equal(patReadA.status, 200);

    const patReadB = await callApi(baseUrl, `/api/v1/workspaces/${wsBId}/tools`, { bearer: patA });
    assert.equal(patReadB.status, 403);
    assert.equal(patReadB.json.code, 'PAT_WORKSPACE_MISMATCH');

    // 6. Custom Studio rejects SSRF private endpoint creation
    const ssrfCustomTool = await callApi(baseUrl, `/api/v1/workspaces/${wsAId}/custom-tools`, {
      method: 'POST',
      cookie: cookieA,
      body: {
        name: 'bad.ssrf_probe',
        description: 'Attempt metadata access',
        httpMethod: 'GET',
        endpointUrl: 'https://169.254.169.254/latest/meta-data/',
        riskLevel: 'read_only',
      },
    });
    assert.equal(ssrfCustomTool.status, 400);
    assert.equal(ssrfCustomTool.json.code, 'EGRESS_BLOCKED');

    // 7. Outbound http.get_json refuses HTTP 302 redirect bounce to metadata IP
    const redirectServer = http.createServer((_req, res) => {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    });
    await new Promise<void>((resolve) => redirectServer.listen(0, '127.0.0.1', resolve));
    const redirectAddr = redirectServer.address();
    const redirectPort = typeof redirectAddr === 'object' && redirectAddr ? redirectAddr.port : 0;

    try {
      await callApi(baseUrl, `/api/v1/workspaces/${wsAId}/connectors`, {
        method: 'POST',
        cookie: cookieA,
        body: { connectorKey: 'http_webhook' },
      });

      await assert.rejects(() =>
        executeWorkspaceTool(db, {
          userId: regA.json.user.id,
          workspaceId: wsAId,
          toolName: 'http.get_json',
          input: { url: `http://127.0.0.1:${redirectPort}/bounce` },
          source: 'console',
          correlationId: 'redirect-ssrf-test',
          allowHttpLocalTest: true,
        })
      );
    } finally {
      await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
