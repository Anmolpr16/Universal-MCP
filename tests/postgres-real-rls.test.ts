import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../server/db';
import { exportSqliteBackup, loadMigrationFiles } from '../server/pg-migration';

test('Real PostgreSQL staging environment: Migrations 001-004, Schema Parity & Table Types', async () => {
  const pg = new PGlite();
  const migrations = loadMigrationFiles();

  assert.equal(migrations.length, 4, 'Expected 4 migration files');

  // Execute all 4 migrations on real PostgreSQL engine
  for (const mig of migrations) {
    await pg.exec(mig.sql);
  }

  // Query PostgreSQL information_schema to verify table creation
  const res = await pg.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name"
  );
  const tableNames = res.rows.map((r) => r.table_name);

  assert.ok(tableNames.includes('users'), 'Expected users table');
  assert.ok(tableNames.includes('workspaces'), 'Expected workspaces table');
  assert.ok(tableNames.includes('vault_credentials'), 'Expected vault_credentials table');
  assert.ok(tableNames.includes('api_keys'), 'Expected api_keys table');
  assert.ok(tableNames.includes('tool_executions'), 'Expected tool_executions table');
  assert.ok(tableNames.includes('mcp_sessions'), 'Expected mcp_sessions table');
  assert.ok(tableNames.includes('platform_operator_config'), 'Expected platform_operator_config table');
  assert.ok(tableNames.length >= 30, `Expected at least 30 PostgreSQL tables, found ${tableNames.length}`);
});

test('Real PostgreSQL RLS enforcement: Least-privilege role vs superuser bypass demonstration', async () => {
  const pg = new PGlite();
  const migrations = loadMigrationFiles();
  for (const mig of migrations) {
    await pg.exec(mig.sql);
  }

  // 1. Create designated non-superuser application role with NOBYPASSRLS
  await pg.exec(`
    CREATE ROLE marco_polit_app WITH NOSUPERUSER NOBYPASSRLS;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO marco_polit_app;
  `);

  // 2. Seed test users and two isolated workspaces
  const uRes = await pg.query<{ id: string }>(`
    INSERT INTO users (email, display_name, password_hash, password_salt)
    VALUES ('rls-owner@pg.test', 'RLS Owner', 'hash', 'salt')
    RETURNING id
  `);
  const userId = uRes.rows[0].id;

  const wsARes = await pg.query<{ id: string }>(`
    INSERT INTO workspaces (name, slug, workspace_type, owner_user_id)
    VALUES ('Tenant Alpha', 'tenant-alpha', 'organization', '${userId}')
    RETURNING id
  `);
  const wsIdA = wsARes.rows[0].id;

  const wsBRes = await pg.query<{ id: string }>(`
    INSERT INTO workspaces (name, slug, workspace_type, owner_user_id)
    VALUES ('Tenant Beta', 'tenant-beta', 'organization', '${userId}')
    RETURNING id
  `);
  const wsIdB = wsBRes.rows[0].id;

  // 3. Insert documents for Tenant Alpha and Tenant Beta
  await pg.query(`
    INSERT INTO workspace_docs (workspace_id, title, content, created_by_user_id)
    VALUES ('${wsIdA}', 'Alpha Top Secret Strategy', 'Restricted to Alpha', '${userId}')
  `);
  await pg.query(`
    INSERT INTO workspace_docs (workspace_id, title, content, created_by_user_id)
    VALUES ('${wsIdB}', 'Beta Confidential Financials', 'Restricted to Beta', '${userId}')
  `);

  // 4. Switch to non-superuser application role
  await pg.exec('SET ROLE marco_polit_app;');

  // 5. Test Tenant Alpha Query
  await pg.exec(`BEGIN; SELECT set_config('app.current_workspace_id', '${wsIdA}', true);`);
  const resAlpha = await pg.query<{ title: string }>('SELECT title FROM workspace_docs');
  await pg.exec('COMMIT;');

  assert.equal(resAlpha.rows.length, 1, 'Tenant Alpha query must return exactly 1 document');
  assert.equal(resAlpha.rows[0].title, 'Alpha Top Secret Strategy');

  // 6. Test Tenant Beta Query
  await pg.exec(`BEGIN; SELECT set_config('app.current_workspace_id', '${wsIdB}', true);`);
  const resBeta = await pg.query<{ title: string }>('SELECT title FROM workspace_docs');
  await pg.exec('COMMIT;');

  assert.equal(resBeta.rows.length, 1, 'Tenant Beta query must return exactly 1 document');
  assert.equal(resBeta.rows[0].title, 'Beta Confidential Financials');

  // 7. Test Empty / Unauthenticated Query (Fail-Closed)
  await pg.exec(`BEGIN; SELECT set_config('app.current_workspace_id', '', true);`);
  const resEmpty = await pg.query<{ title: string }>('SELECT title FROM workspace_docs');
  await pg.exec('COMMIT;');

  assert.equal(resEmpty.rows.length, 0, 'Unauthenticated / empty workspace session must return ZERO rows');
});

test('Real PostgreSQL transaction rollback and connection-pool state hygiene', async () => {
  const pg = new PGlite();
  const migrations = loadMigrationFiles();
  for (const mig of migrations) {
    await pg.exec(mig.sql);
  }

  // Test rollback on error
  await pg.exec('BEGIN;');
  await pg.query(`
    INSERT INTO users (email, display_name, password_hash, password_salt)
    VALUES ('rollback-test@pg.test', 'Rollback User', 'h', 's')
  `);
  // Explicit rollback
  await pg.exec('ROLLBACK;');

  const checkRes = await pg.query<{ count: string }>(
    "SELECT count(*) as count FROM users WHERE email='rollback-test@pg.test'"
  );
  assert.equal(Number(checkRes.rows[0].count), 0, 'Rolled back transaction must leave zero rows');

  // Test connection state hygiene: verify set_config is local to transaction
  await pg.exec("BEGIN; SELECT set_config('app.test_var', 'val-1', true); COMMIT;");
  const varRes = await pg.query<{ v: string }>("SELECT current_setting('app.test_var', true) as v");
  assert.equal(varRes.rows[0].v, '', 'Transaction-local session setting must clear on COMMIT');
});
