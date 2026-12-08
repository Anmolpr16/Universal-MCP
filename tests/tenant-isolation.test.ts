import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app';
import { openDatabase } from '../server/db';

interface ClientAgent {
  cookie: string;
}

async function startTestServer() {
  const db = openDatabase(':memory:');
  const app = createApp(db);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { server, baseUrl, db };
}

function extractSessionCookie(res: Response): string {
  const setCookies = res.headers.getSetCookie?.() ?? [];
  for (const c of setCookies) {
    if (c.startsWith('one_session=')) {
      return c.split(';')[0];
    }
  }
  const raw = res.headers.get('set-cookie') ?? '';
  const match = raw.match(/one_session=[^;]+/);
  return match ? match[0] : '';
}

async function apiCall(
  baseUrl: string,
  path: string,
  opts: {
    method?: string;
    agent?: ClientAgent;
    body?: unknown;
    omitCsrfHeader?: boolean;
  } = {}
) {
  const headers: Record<string, string> = {};
  if (!opts.omitCsrfHeader) {
    headers['X-Requested-With'] = 'MARCO-POLIT-Web';
  }
  if (opts.agent?.cookie) {
    headers['Cookie'] = opts.agent.cookie;
  }
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  const newCookie = extractSessionCookie(res);
  if (newCookie && opts.agent) {
    opts.agent.cookie = newCookie;
  }
  return { status: res.status, json, text, newCookie };
}

test('Two-tenant isolation, personal vs shared secret boundaries, CSRF, and session revocation', async () => {
  const { server, baseUrl, db } = await startTestServer();
  try {
    const agentA: ClientAgent = { cookie: '' };
    const agentB: ClientAgent = { cookie: '' };
    const agentC: ClientAgent = { cookie: '' };

    // 1. Register Tenant A (Alice) and Tenant B (Bob)
    const regA = await apiCall(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      agent: agentA,
      body: {
        email: 'alice@tenant-a.test',
        displayName: 'Alice TenantA',
        password: 'TenantAPass#2026',
        useCase: 'developer',
        confirmAdultAge: true,
      },
    });
    assert.equal(regA.status, 201);
    assert.ok(agentA.cookie.startsWith('one_session='));

    const regB = await apiCall(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      agent: agentB,
      body: {
        email: 'bob@tenant-b.test',
        displayName: 'Bob TenantB',
        password: 'TenantBPass#2026',
        useCase: 'designer',
        confirmAdultAge: true,
      },
    });
    assert.equal(regB.status, 201);
    assert.ok(agentB.cookie.startsWith('one_session='));

    // 2. Create Org Workspace A and Org Workspace B
    const wsARes = await apiCall(baseUrl, '/api/v1/workspaces', {
      method: 'POST',
      agent: agentA,
      body: { name: 'Alpha Org', workspaceType: 'organization', useCase: 'developer' },
    });
    assert.equal(wsARes.status, 201);
    const wsAId = wsARes.json.workspace.id;

    const wsBRes = await apiCall(baseUrl, '/api/v1/workspaces', {
      method: 'POST',
      agent: agentB,
      body: { name: 'Beta Org', workspaceType: 'organization', useCase: 'designer' },
    });
    assert.equal(wsBRes.status, 201);
    const wsBId = wsBRes.json.workspace.id;

    // 3. Store secrets in Tenant A and Tenant B
    const secretAPlain = 'alpha-super-secret-value-9911';
    const secretBPlain = 'beta-super-secret-value-8822';
    const alicePersonalPlain = 'alice-personal-secret-7733';

    const credARes = await apiCall(baseUrl, `/api/v1/workspaces/${wsAId}/vault`, {
      method: 'POST',
      agent: agentA,
      body: {
        provider: 'Google Gemini',
        label: 'Alpha Shared Key',
        credentialType: 'ai_api_key',
        scope: 'shared_workspace',
        secret: secretAPlain,
      },
    });
    assert.equal(credARes.status, 201);
    assert.ok(!credARes.text.includes(secretAPlain), 'Plaintext secret leaked in create response');

    const credAPersonalRes = await apiCall(baseUrl, `/api/v1/workspaces/${wsAId}/vault`, {
      method: 'POST',
      agent: agentA,
      body: {
        provider: 'GitHub',
        label: 'Alice Personal PAT',
        credentialType: 'app_api_key',
        scope: 'personal',
        secret: alicePersonalPlain,
      },
    });
    assert.equal(credAPersonalRes.status, 201);
    const alicePersonalCredId = credAPersonalRes.json.credential.id;

    const credBRes = await apiCall(baseUrl, `/api/v1/workspaces/${wsBId}/vault`, {
      method: 'POST',
      agent: agentB,
      body: {
        provider: 'Anthropic Claude',
        label: 'Beta Shared Key',
        credentialType: 'ai_api_key',
        scope: 'shared_workspace',
        secret: secretBPlain,
      },
    });
    assert.equal(credBRes.status, 201);
    const credBId = credBRes.json.credential.id;

    // 4. Cross-Tenant Attacks: Tenant A attempts to access Tenant B
    const crossSwitch = await apiCall(baseUrl, `/api/v1/workspaces/${wsBId}/switch`, {
      method: 'POST',
      agent: agentA,
    });
    assert.equal(crossSwitch.status, 403);

    const crossMembers = await apiCall(baseUrl, `/api/v1/workspaces/${wsBId}/members`, {
      agent: agentA,
    });
    assert.equal(crossMembers.status, 403);

    const crossVaultRead = await apiCall(baseUrl, `/api/v1/workspaces/${wsBId}/vault`, {
      agent: agentA,
    });
    assert.equal(crossVaultRead.status, 403);
    assert.ok(!crossVaultRead.text.includes(secretBPlain));

    const crossVaultRotate = await apiCall(
      baseUrl,
      `/api/v1/workspaces/${wsBId}/vault/${credBId}/rotate`,
      {
        method: 'POST',
        agent: agentA,
        body: { secret: 'hijacked-secret-0000' },
      }
    );
    assert.equal(crossVaultRotate.status, 403);

    const crossVaultDelete = await apiCall(
      baseUrl,
      `/api/v1/workspaces/${wsBId}/vault/${credBId}`,
      {
        method: 'DELETE',
        agent: agentA,
      }
    );
    assert.equal(crossVaultDelete.status, 403);

    const crossAudit = await apiCall(baseUrl, `/api/v1/workspaces/${wsBId}/audit`, {
      agent: agentA,
    });
    assert.equal(crossAudit.status, 403);

    // 5. Same-workspace Personal Credential Isolation (Member Charlie cannot see Alice's personal key)
    const regC = await apiCall(baseUrl, '/api/v1/auth/register', {
      method: 'POST',
      agent: agentC,
      body: {
        email: 'charlie@tenant-a.test',
        displayName: 'Charlie Member',
        password: 'CharliePass#2026',
        useCase: 'developer',
        confirmAdultAge: true,
      },
    });
    assert.equal(regC.status, 201);

    const inviteRes = await apiCall(baseUrl, `/api/v1/workspaces/${wsAId}/invitations`, {
      method: 'POST',
      agent: agentA,
      body: { email: 'charlie@tenant-a.test', role: 'member' },
    });
    assert.equal(inviteRes.status, 201);

    // Bob cannot steal Charlie's invite code
    const bobStealInvite = await apiCall(baseUrl, '/api/v1/invitations/accept', {
      method: 'POST',
      agent: agentB,
      body: { inviteCode: inviteRes.json.inviteCode },
    });
    assert.equal(bobStealInvite.status, 403);

    // Charlie accepts invite
    const charlieJoin = await apiCall(baseUrl, '/api/v1/invitations/accept', {
      method: 'POST',
      agent: agentC,
      body: { inviteCode: inviteRes.json.inviteCode },
    });
    assert.equal(charlieJoin.status, 200);

    // Charlie reads Workspace A vault: sees shared key, does NOT see Alice's personal key
    const charlieVault = await apiCall(baseUrl, `/api/v1/workspaces/${wsAId}/vault`, {
      agent: agentC,
    });
    assert.equal(charlieVault.status, 200);
    const idsVisibleToCharlie = charlieVault.json.credentials.map((c: { id: string }) => c.id);
    assert.ok(!idsVisibleToCharlie.includes(alicePersonalCredId));
    assert.ok(!charlieVault.text.includes(secretAPlain));
    assert.ok(!charlieVault.text.includes(alicePersonalPlain));

    // Charlie cannot revoke Alice's personal credential
    const charlieRevokePersonal = await apiCall(
      baseUrl,
      `/api/v1/workspaces/${wsAId}/vault/${alicePersonalCredId}`,
      { method: 'DELETE', agent: agentC }
    );
    assert.equal(charlieRevokePersonal.status, 403);

    // 6. Removing Charlie immediately revokes Charlie's access to Workspace A
    const membersRes = await apiCall(baseUrl, `/api/v1/workspaces/${wsAId}/members`, {
      agent: agentA,
    });
    const charlieMembership = membersRes.json.members.find(
      (m: { email: string }) => m.email === 'charlie@tenant-a.test'
    );
    assert.ok(charlieMembership);

    const removeRes = await apiCall(
      baseUrl,
      `/api/v1/workspaces/${wsAId}/members/${charlieMembership.id}`,
      { method: 'DELETE', agent: agentA }
    );
    assert.equal(removeRes.status, 200);

    const charlieAfterRemoval = await apiCall(baseUrl, `/api/v1/workspaces/${wsAId}/vault`, {
      agent: agentC,
    });
    assert.equal(charlieAfterRemoval.status, 403);

    // 7. Secret Leakage Check in Audit Logs & Export
    const aliceAudit = await apiCall(baseUrl, `/api/v1/workspaces/${wsAId}/audit`, {
      agent: agentA,
    });
    assert.equal(aliceAudit.status, 200);
    assert.ok(!aliceAudit.text.includes(secretAPlain));
    assert.ok(!aliceAudit.text.includes(alicePersonalPlain));

    const aliceExport = await apiCall(baseUrl, '/api/v1/account/export', { agent: agentA });
    assert.equal(aliceExport.status, 200);
    assert.ok(!aliceExport.text.includes(secretAPlain));
    assert.ok(!aliceExport.text.includes(alicePersonalPlain));

    // 8. CSRF Header Rejection on Cookie-Authenticated Mutation
    const csrfBlocked = await apiCall(baseUrl, `/api/v1/workspaces`, {
      method: 'POST',
      agent: agentA,
      omitCsrfHeader: true,
      body: { name: 'Should Fail', workspaceType: 'organization', useCase: 'business' },
    });
    assert.equal(csrfBlocked.status, 403);
    assert.equal(csrfBlocked.json.code, 'CSRF_REJECTED');

    // 9. Session Rotation invalidates previous session cookie
    const oldCookie = agentA.cookie;
    const rotateRes = await apiCall(baseUrl, '/api/v1/auth/rotate', {
      method: 'POST',
      agent: agentA,
    });
    assert.equal(rotateRes.status, 200);
    assert.notEqual(agentA.cookie, oldCookie);

    const reuseOldSession = await apiCall(baseUrl, '/api/v1/auth/me', {
      agent: { cookie: oldCookie },
    });
    assert.equal(reuseOldSession.status, 401);

    const useNewSession = await apiCall(baseUrl, '/api/v1/auth/me', {
      agent: agentA,
    });
    assert.equal(useNewSession.status, 200);

    // 10. Data Rights: Correction (PATCH /account), Export (personal docs + audit), Deletion (DELETE /account)
    const updateProfile = await apiCall(baseUrl, '/api/v1/account', {
      method: 'PATCH',
      agent: agentC,
      body: { displayName: 'Charlie Corrected' },
    });
    assert.equal(updateProfile.status, 200);
    assert.equal(updateProfile.json.user.displayName, 'Charlie Corrected');

    const charlieExport = await apiCall(baseUrl, '/api/v1/account/export', { agent: agentC });
    assert.equal(charlieExport.status, 200);
    assert.equal(charlieExport.json.user.displayName, 'Charlie Corrected');
    assert.ok(Array.isArray(charlieExport.json.personalDocuments));
    assert.ok(Array.isArray(charlieExport.json.recentAuditEvents));
    assert.ok(!charlieExport.text.includes(secretAPlain));

    const deleteCharlie = await apiCall(baseUrl, '/api/v1/account', {
      method: 'DELETE',
      agent: agentC,
      body: { password: 'CharliePass#2026' },
    });
    assert.equal(deleteCharlie.status, 200);
    assert.equal(deleteCharlie.json.deleted, true);

    const charlieAfterDelete = await apiCall(baseUrl, '/api/v1/auth/me', { agent: agentC });
    assert.equal(charlieAfterDelete.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
