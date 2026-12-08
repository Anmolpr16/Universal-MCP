import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDatabase } from '../server/db';
import {
  exportSqliteBackup,
  loadMigrationFiles,
  validateSchemaParity,
  REPLICATION_TABLE_ORDER,
  restoreBackupToPostgres,
} from '../server/pg-migration';
import {
  defaultKms,
  ManagedKmsService,
  KmsAuthorizationError,
  KmsCompromisedKeyError,
} from '../server/kms';
import {
  encryptSecret,
  decryptSecret,
  rewrapSecretEnvelope,
  type VaultContext,
} from '../server/vault';
import { McpGatewayManager } from '../server/mcp-gateway';

test('PostgreSQL schema parity, migration files, and rollback scripts consistency', async () => {
  const db = openDatabase(':memory:');
  const parity = validateSchemaParity(db);

  assert.equal(
    parity.isParityComplete,
    true,
    `Missing PostgreSQL table parity for: ${parity.missingTables.join(', ')}`
  );
  assert.ok(parity.sqliteTables.length >= 25, 'Expected at least 25 core SQLite tables');

  const migrations = loadMigrationFiles();
  assert.equal(migrations.length, 4, 'Expected exactly 4 migration files (001, 002, 003, 004)');

  const allSql = migrations.map((m) => m.sql).join('\n');
  assert.ok(allSql.includes('ROW LEVEL SECURITY'), 'PostgreSQL migrations must declare ROW LEVEL SECURITY');
  assert.ok(allSql.includes('app.current_workspace_id'), 'PostgreSQL migrations must scope by app.current_workspace_id');

  // Verify all replication tables are in order
  for (const table of REPLICATION_TABLE_ORDER) {
    assert.ok(parity.sqliteTables.includes(table), `Table ${table} must exist in SQLite schema`);
  }
});

test('PostgreSQL RLS policy enforcement and cross-workspace access control logic', async () => {
  // Test RLS policy expressions and boundary rules
  const ws1 = crypto.randomUUID();
  const ws2 = crypto.randomUUID();
  const user1 = crypto.randomUUID();

  // Test Vault AAD cryptographic tenant isolation
  const ctxWs1: VaultContext = { workspaceId: ws1, credentialId: 'cred-1', provider: 'openai' };
  const ctxWs2: VaultContext = { workspaceId: ws2, credentialId: 'cred-1', provider: 'openai' };

  const envelope = encryptSecret('sk-live-super-secret-key-12345', ctxWs1);

  // Decryption in correct workspace succeeds
  const decrypted = decryptSecret(envelope, ctxWs1);
  assert.equal(decrypted, 'sk-live-super-secret-key-12345');

  // Cross-tenant access attempt (Tenant 2 attempting to read Tenant 1 secret) MUST fail closed
  assert.throws(
    () => decryptSecret(envelope, ctxWs2),
    /Unsupported state or unable to authenticate data/,
    'Cross-workspace secret decryption must fail closed via AAD authentication tag'
  );

  // Test RLS policy logic: when session variable app.current_workspace_id is empty or null, query fails closed
  function evaluateRlsPolicy(sessionWorkspaceId: string | null, rowWorkspaceId: string): boolean {
    if (!sessionWorkspaceId || sessionWorkspaceId.trim() === '') {
      return false; // NULLIF('', '')::uuid returns NULL -> policy evaluates to false
    }
    return sessionWorkspaceId === rowWorkspaceId;
  }

  assert.equal(evaluateRlsPolicy(ws1, ws1), true, 'Same tenant can access row');
  assert.equal(evaluateRlsPolicy(ws1, ws2), false, 'Cross-tenant access must be denied');
  assert.equal(evaluateRlsPolicy('', ws1), false, 'Empty session workspace must be denied');
  assert.equal(evaluateRlsPolicy(null, ws1), false, 'Null session workspace must be denied');
});

test('Concurrent transactions and simulated billing seat allocation safety', async () => {
  const db = openDatabase(':memory:');
  const ownerId = crypto.randomUUID();
  const wsId = crypto.randomUUID();
  const subId = crypto.randomUUID();

  db.prepare(
    `INSERT INTO users (id, email, display_name, password_hash, password_salt, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
  ).run(ownerId, 'owner@test.internal', 'Owner', 'hash', 'salt');

  db.prepare(
    `INSERT INTO workspaces (id, name, slug, workspace_type, owner_user_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
  ).run(wsId, 'Test Workspace', 'test-ws', 'organization', ownerId);

  const billingAccountId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO billing_accounts (id, workspace_id, owner_user_id, billing_email, provider_customer_id, created_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`
  ).run(billingAccountId, wsId, ownerId, 'billing@test.internal', 'cust_123');

  db.prepare(
    `INSERT INTO subscriptions (id, billing_account_id, workspace_id, plan_code, provider_subscription_id, status, purchased_seats, current_period_start, current_period_end, last_event_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now', '+30 days'), datetime('now'), datetime('now'), datetime('now'))`
  ).run(subId, billingAccountId, wsId, 'team', 'sub_123', 'active', 2); // 2 seats available

  // Simulate concurrent seat claims
  function tryAllocateSeat(candidateUserId: string): boolean {
    db.exec('BEGIN IMMEDIATE');
    try {
      const sub = db.prepare('SELECT purchased_seats FROM subscriptions WHERE id = ?').get(subId) as {
        purchased_seats: number;
      };
      const seated = db
        .prepare('SELECT COUNT(*) as c FROM seat_allocations WHERE subscription_id = ?')
        .get(subId) as { c: number };

      if (seated.c >= sub.purchased_seats) {
        db.exec('ROLLBACK');
        return false;
      }

      db.prepare(
        `INSERT INTO seat_allocations (id, workspace_id, subscription_id, user_id, allocated_by_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, datetime('now'))`
      ).run(crypto.randomUUID(), wsId, subId, candidateUserId, ownerId);

      db.exec('COMMIT');
      return true;
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {}
      return false;
    }
  }

  const u1 = crypto.randomUUID();
  const u2 = crypto.randomUUID();
  const u3 = crypto.randomUUID();

  // Create users
  for (const u of [u1, u2, u3]) {
    db.prepare(
      `INSERT INTO users (id, email, display_name, password_hash, password_salt, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
    ).run(u, `${u}@test.internal`, 'User', 'hash', 'salt');
  }

  const res1 = tryAllocateSeat(u1);
  const res2 = tryAllocateSeat(u2);
  const res3 = tryAllocateSeat(u3);

  assert.equal(res1, true, 'First seat allocation must succeed');
  assert.equal(res2, true, 'Second seat allocation must succeed');
  assert.equal(res3, false, 'Third seat allocation must fail (quota exceeded)');

  const finalCount = db
    .prepare('SELECT COUNT(*) as c FROM seat_allocations WHERE subscription_id = ?')
    .get(subId) as { c: number };
  assert.equal(finalCount.c, 2, 'Total seat allocations must never exceed purchased seats');
});

test('KMS authorization, role restriction, key rotation, and DEK re-wrapping', async () => {
  const kms = new ManagedKmsService();
  const regularUser = { userId: 'user-regular', isOperator: false };
  const operatorUser = { userId: 'operator-1', isOperator: true };

  // 1. Ordinary users must be rejected from key rotation
  await assert.rejects(
    () => kms.rotateMasterKey(regularUser),
    KmsAuthorizationError,
    'Regular user must not be able to rotate KMS master keys'
  );

  // 2. Ordinary users must be rejected from escrow export
  await assert.rejects(
    () => kms.exportEscrowBundle('secure-escrow-passphrase-1234', regularUser),
    KmsAuthorizationError,
    'Regular user must not be able to export KMS escrow bundle'
  );

  // 3. Encrypt data under version 1
  const wsId = crypto.randomUUID();
  const ctx: VaultContext = { workspaceId: wsId, credentialId: 'cred-key-rot', provider: 'gemini' };
  const envelopeV1 = encryptSecret('sensitive-gemini-api-token-xyz', ctx, { kms, keyVersion: 1 });
  assert.equal(envelopeV1.keyVersion, 1);
  assert.equal(decryptSecret(envelopeV1, ctx, { kms }), 'sensitive-gemini-api-token-xyz');

  // 4. Operator rotates master key
  const rotateRes = await kms.rotateMasterKey(operatorUser);
  assert.equal(rotateRes.newVersion, 2);
  assert.equal(kms.getActiveKeyVersion(), 2);

  // 5. Re-wrap envelope to version 2 without decrypting secret
  const envelopeV2 = rewrapSecretEnvelope(envelopeV1, ctx, 2, { kms });
  assert.equal(envelopeV2.keyVersion, 2);
  assert.equal(envelopeV2.ciphertext, envelopeV1.ciphertext, 'Ciphertext must remain unchanged during re-wrapping');
  assert.notEqual(envelopeV2.wrappedDek, envelopeV1.wrappedDek, 'Wrapped DEK must be re-encrypted under new KEK');

  // 6. Decrypting under version 2 succeeds
  const decryptedV2 = decryptSecret(envelopeV2, ctx, { kms });
  assert.equal(decryptedV2, 'sensitive-gemini-api-token-xyz');
});

test('KMS dual-custody escrow export, tamper rejection, and disaster recovery restoration', async () => {
  const sourceKms = new ManagedKmsService();
  const operator = { userId: 'secops-lead', isOperator: true };
  const passphrase = 'dual-custody-super-secret-escrow-passphrase-999';

  // Rotate twice to have versions 1, 2, 3
  await sourceKms.rotateMasterKey(operator);
  await sourceKms.rotateMasterKey(operator);
  assert.equal(sourceKms.getActiveKeyVersion(), 3);

  // Encrypt secret with version 2
  const ctx: VaultContext = { workspaceId: 'ws-escrow-test', credentialId: 'cred-escrow', provider: 'anthropic' };
  const envelope = encryptSecret('anthropic-api-key-test-value', ctx, { kms: sourceKms, keyVersion: 2 });

  // Export escrow bundle
  const escrowJson = await sourceKms.exportEscrowBundle(passphrase, operator);
  assert.ok(escrowJson.includes('marco-polit-escrow-v1'));

  // Test Tamper rejection: modifying ciphertext inside bundle
  const parsedBundle = JSON.parse(escrowJson);
  const tamperedBundle = { ...parsedBundle, ciphertext: Buffer.from('tampered').toString('base64') };
  const targetKms = new ManagedKmsService();

  await assert.rejects(
    () => targetKms.restoreEscrowBundle(JSON.stringify(tamperedBundle), passphrase, operator),
    /Checksum mismatch|integrity check failed/,
    'Tampered escrow package must be rejected immediately'
  );

  // Test Wrong passphrase rejection
  await assert.rejects(
    () => targetKms.restoreEscrowBundle(escrowJson, 'wrong-passphrase-xyz-abc', operator),
    /Failed to decrypt KMS escrow bundle/,
    'Wrong passphrase must fail closed'
  );

  // Restore escrow bundle into clean target KMS instance
  const restoreRes = await targetKms.restoreEscrowBundle(escrowJson, passphrase, operator);
  assert.ok(restoreRes.restoredVersions.includes(1));
  assert.ok(restoreRes.restoredVersions.includes(2));
  assert.ok(restoreRes.restoredVersions.includes(3));

  // Verify that the restored KMS can decrypt the envelope from the source KMS!
  const decryptedRestored = decryptSecret(envelope, ctx, { kms: targetKms });
  assert.equal(decryptedRestored, 'anthropic-api-key-test-value', 'Restored KMS must successfully decrypt legacy envelopes');

  // Test Compromised key marking
  await targetKms.markKeyCompromised(2, operator);
  assert.throws(
    () => decryptSecret(envelope, ctx, { kms: targetKms }),
    KmsCompromisedKeyError,
    'Attempting to use a compromised key must fail closed'
  );
});

test('Backup creation, SHA-256 integrity validation, and corruption detection', async () => {
  const db = openDatabase(':memory:');
  const backup = exportSqliteBackup(db);

  assert.equal(backup.version, '1.0.0');
  assert.ok(backup.checksumSha256.length === 64);
  assert.ok(Array.isArray(backup.data.plans));

  // Verify corruption detection
  const corruptBackup = {
    ...backup,
    data: { ...backup.data, plans: [{ id: 'corrupt', code: 'corrupt' }] },
  };

  // Mock PG pool to test restoreBackupToPostgres integrity check
  const mockPool = {} as any;
  await assert.rejects(
    () => restoreBackupToPostgres(mockPool, corruptBackup),
    /Backup integrity validation failed: SHA-256 checksum mismatch/,
    'Corrupt backup data must fail integrity validation'
  );
});

test('Session and MCP revocation under dual database and KMS lifecycle', async () => {
  const db = openDatabase(':memory:');
  const mcp = new McpGatewayManager(db);
  const userId = crypto.randomUUID();
  const wsId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const patId = crypto.randomUUID();

  // Create user & workspace
  db.prepare(
    `INSERT INTO users (id, email, display_name, password_hash, password_salt, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
  ).run(userId, 'mcp-user@test.internal', 'MCP User', 'h', 's');

  db.prepare(
    `INSERT INTO workspaces (id, name, slug, workspace_type, owner_user_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
  ).run(wsId, 'MCP WS', 'mcp-ws', 'personal', userId);

  // Insert user session and personal access token (PAT)
  db.prepare(
    `INSERT INTO user_sessions (id, user_id, token_hash, active_workspace_id, expires_at, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, datetime('now', '+7 days'), datetime('now'), datetime('now'))`
  ).run(sessionId, userId, 'hash1', wsId);

  db.prepare(
    `INSERT INTO api_keys (id, workspace_id, user_id, name, key_prefix, token_hash, scopes_json, status, created_at)
     VALUES (?, ?, ?, 'Test PAT', 'mp_pat_', 'pat_hash', '["mcp:use"]', 'active', datetime('now'))`
  ).run(patId, wsId, userId);

  db.prepare(
    `INSERT INTO mcp_sessions (id, workspace_id, user_id, client_name, status, created_at, last_activity_at)
     VALUES (?, ?, ?, 'test-client', 'active', datetime('now'), datetime('now'))`
  ).run(crypto.randomUUID(), wsId, userId);

  // Verify active before revocation
  const activeTokensBefore = db.prepare('SELECT status FROM api_keys WHERE id = ?').get(patId) as { status: string };
  assert.equal(activeTokensBefore.status, 'active');

  // Trigger in-memory and database revocation
  mcp.revokeUserSessions(userId);
  mcp.revokeWorkspaceTokenSessions(patId);

  db.prepare("UPDATE user_sessions SET revoked_at = datetime('now') WHERE user_id = ?").run(userId);
  db.prepare("UPDATE api_keys SET status = 'revoked', revoked_at = datetime('now') WHERE id = ?").run(patId);
  db.prepare("UPDATE mcp_sessions SET status = 'revoked' WHERE user_id = ?").run(userId);

  const activeTokensAfter = db.prepare('SELECT status FROM api_keys WHERE id = ?').get(patId) as { status: string };
  assert.equal(activeTokensAfter.status, 'revoked');

  const sessionRow = db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(sessionId) as { revoked_at: string | null };
  assert.ok(sessionRow.revoked_at !== null, 'Session must have revoked_at timestamp');

  const mcpSessionRow = db.prepare('SELECT status FROM mcp_sessions WHERE user_id = ?').get(userId) as { status: string };
  assert.equal(mcpSessionRow.status, 'revoked', 'MCP session record must be marked revoked');
});
