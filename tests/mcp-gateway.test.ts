import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/app';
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

test('MCP Gateway enforces tenant isolation, session hijacking protection, approval gates, and immediate PAT revocation', async () => {
  const { server, baseUrl, db } = await startTestServer();
  try {
    // 1. Register Tenant A and Tenant B + seed unique workspace docs
    const regA = await callApi(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'mcp-alice@one.test',
        displayName: 'MCP Alice',
        password: 'McpPassword#2026',
        useCase: 'developer',
        confirmAdultAge: true,
      },
    });
    const cookieA = regA.cookie;
    const wsA = regA.json.activeWorkspace.id;

    const regB = await callApi(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'mcp-bob@one.test',
        displayName: 'MCP Bob',
        password: 'McpPassword#2026',
        useCase: 'designer',
        confirmAdultAge: true,
      },
    });
    const cookieB = regB.cookie;
    const wsB = regB.json.activeWorkspace.id;

    await callApi(baseUrl, `/api/v1/workspaces/${wsA}/docs`, {
      method: 'POST',
      cookie: cookieA,
      body: { title: 'Alpha Confidential Spec', content: 'Only for Tenant Alpha' },
    });
    await callApi(baseUrl, `/api/v1/workspaces/${wsB}/docs`, {
      method: 'POST',
      cookie: cookieB,
      body: { title: 'Beta Private Brief', content: 'Only for Tenant Beta' },
    });

    // Issue PATs
    const keyARes = await callApi(baseUrl, `/api/v1/workspaces/${wsA}/api-keys`, {
      method: 'POST',
      cookie: cookieA,
      body: { name: 'Alice MCP Client', scopes: ['mcp:use', 'tools:execute'] },
    });
    const patAId = keyARes.json.apiKey.id;
    const patA = keyARes.json.plaintextToken as string;

    const keyBRes = await callApi(baseUrl, `/api/v1/workspaces/${wsB}/api-keys`, {
      method: 'POST',
      cookie: cookieB,
      body: { name: 'Bob MCP Client', scopes: ['mcp:use', 'tools:execute'] },
    });
    const patB = keyBRes.json.plaintextToken as string;

    // 2. Connect MCP Client A & Client B via Streamable HTTP
    const gatewayUrl = new URL(`${baseUrl}/api/v1/mcp/gateway`);
    const clientA = new Client({ name: 'test-client-a', version: '1.0.0' });
    const transportA = new StreamableHTTPClientTransport(gatewayUrl, {
      requestInit: { headers: { Authorization: `Bearer ${patA}` } },
    });
    await clientA.connect(transportA);

    const clientB = new Client({ name: 'test-client-b', version: '1.0.0' });
    const transportB = new StreamableHTTPClientTransport(gatewayUrl, {
      requestInit: { headers: { Authorization: `Bearer ${patB}` } },
    });
    await clientB.connect(transportB);

    const listedA = await clientA.listTools();
    assert.ok(listedA.tools.some((t) => t.name === 'docs.list'));

    // 3. Tenant A calls docs.list over MCP -> sees ONLY Alpha doc
    const docsA = await clientA.callTool({ name: 'docs.list', arguments: {} });
    const textA = (docsA.content as Array<{ text?: string }>)[0]?.text ?? '';
    assert.ok(textA.includes('Alpha Confidential Spec'));
    assert.ok(!textA.includes('Beta Private Brief'));

    // Tenant B calls docs.list over MCP -> sees ONLY Beta doc
    const docsB = await clientB.callTool({ name: 'docs.list', arguments: {} });
    const textB = (docsB.content as Array<{ text?: string }>)[0]?.text ?? '';
    assert.ok(textB.includes('Beta Private Brief'));
    assert.ok(!textB.includes('Alpha Confidential Spec'));

    // 4. Consequential tool over MCP returns pending_approval & does NOT auto-write
    const writeViaMcp = await clientA.callTool({
      name: 'docs.write',
      arguments: { title: 'Unapproved MCP Write', content: 'Must await approval' },
    });
    const writeText = (writeViaMcp.content as Array<{ text?: string }>)[0]?.text ?? '';
    const writeJson = JSON.parse(writeText);
    assert.equal(writeJson.status, 'pending_approval');

    const docsAfterMcpWrite = await callApi(baseUrl, `/api/v1/workspaces/${wsA}/docs`, {
      cookie: cookieA,
    });
    assert.equal(docsAfterMcpWrite.json.docs.length, 1);

    // 5. Session hijacking attempt: Tenant B tries Tenant A's mcp-session-id -> 403
    const sessionAId = transportA.sessionId;
    assert.ok(sessionAId);
    const hijackRes = await fetch(gatewayUrl.toString(), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${patB}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'mcp-session-id': sessionAId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} }),
    });
    assert.equal(hijackRes.status, 403);

    // 6. Revoking PAT A immediately terminates Client A access
    const revokeRes = await callApi(baseUrl, `/api/v1/workspaces/${wsA}/api-keys/${patAId}`, {
      method: 'DELETE',
      cookie: cookieA,
    });
    assert.equal(revokeRes.status, 200);

    const postRevokeRes = await fetch(gatewayUrl.toString(), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${patA}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'tools/list', params: {} }),
    });
    assert.equal(postRevokeRes.status, 401);

    await transportA.close().catch(() => {});
    await transportB.close().catch(() => {});
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
