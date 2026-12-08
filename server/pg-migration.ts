import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type pg from 'pg';
import { withSystemTransaction } from './pg-adapter';

export interface MigrationFile {
  id: string;
  filename: string;
  sql: string;
}

export interface MigrationReport {
  appliedCount: number;
  migrations: string[];
  durationMs: number;
}

export interface ParityValidationReport {
  sqliteTables: string[];
  pgTables: string[];
  matchedTables: string[];
  missingTables: string[];
  isParityComplete: boolean;
}

export interface DataMigrationReport {
  transferredTables: Array<{ table: string; rowCount: number }>;
  totalRows: number;
  integrityVerified: boolean;
  durationMs: number;
}

export interface BackupBundle {
  version: string;
  createdAt: string;
  source: 'sqlite' | 'postgresql';
  checksumSha256: string;
  data: Record<string, unknown[]>;
}

// Ordered table migration sequence to respect foreign-key dependencies
export const REPLICATION_TABLE_ORDER = [
  'users',
  'user_sessions',
  'workspaces',
  'workspace_policies',
  'workspace_members',
  'workspace_invitations',
  'vault_credentials',
  'api_keys',
  'model_configs',
  'connected_apps',
  'workspace_docs',
  'custom_tools',
  'tool_permissions',
  'tool_approvals',
  'tool_executions',
  'workflow_definitions',
  'workflow_executions',
  'mcp_bridges',
  'mcp_sessions',
  'plans',
  'billing_accounts',
  'subscriptions',
  'seat_allocations',
  'invoices',
  'payment_webhook_events',
  'usage_events',
  'platform_feature_flags',
  'support_feedback',
  'audit_logs',
  'platform_operator_config',
  'traffic_restrictions',
  'incident_records',
];

/**
 * Loads all PostgreSQL migration SQL files in deterministic alphanumeric order.
 */
export function loadMigrationFiles(migrationsDir?: string): MigrationFile[] {
  const dir = migrationsDir || path.resolve(process.cwd(), 'db', 'migrations');
  if (!fs.existsSync(dir)) {
    return [];
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  return files.map((filename) => {
    const fullPath = path.join(dir, filename);
    const sql = fs.readFileSync(fullPath, 'utf8');
    const id = path.basename(filename, '.sql');
    return { id, filename, sql };
  });
}

/**
 * Applies pending PostgreSQL migrations using a tracking table.
 */
export async function applyPgMigrations(
  pool: pg.Pool,
  migrationsDir?: string
): Promise<MigrationReport> {
  const start = Date.now();
  const migrations = loadMigrationFiles(migrationsDir);
  const applied: string[] = [];

  await withSystemTransaction(pool, async (client) => {
    // Create schema migrations table if not exists
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existingRes = await client.query<{ id: string }>(
      'SELECT id FROM schema_migrations'
    );
    const existingIds = new Set(existingRes.rows.map((r) => r.id));

    for (const mig of migrations) {
      if (!existingIds.has(mig.id)) {
        await client.query(mig.sql);
        await client.query(
          'INSERT INTO schema_migrations (id, filename) VALUES ($1, $2)',
          [mig.id, mig.filename]
        );
        applied.push(mig.id);
      }
    }
  });

  return {
    appliedCount: applied.length,
    migrations: applied,
    durationMs: Date.now() - start,
  };
}

/**
 * Validates table schema parity between SQLite and PostgreSQL migrations.
 */
export function validateSchemaParity(sqliteDb: DatabaseSync): ParityValidationReport {
  const sqliteTablesRes = sqliteDb
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;

  const sqliteTables = sqliteTablesRes.map((r) => r.name).sort();
  const migrations = loadMigrationFiles();
  const allSql = migrations.map((m) => m.sql.toLowerCase()).join('\n');

  const matchedTables: string[] = [];
  const missingTables: string[] = [];

  for (const t of sqliteTables) {
    if (allSql.includes(`create table if not exists ${t.toLowerCase()}`) ||
        allSql.includes(`create table ${t.toLowerCase()}`)) {
      matchedTables.push(t);
    } else {
      missingTables.push(t);
    }
  }

  return {
    sqliteTables,
    pgTables: REPLICATION_TABLE_ORDER,
    matchedTables,
    missingTables,
    isParityComplete: missingTables.length === 0,
  };
}

/**
 * Extracts data from SQLite database into an integrity-validated backup bundle.
 */
export function exportSqliteBackup(sqliteDb: DatabaseSync): BackupBundle {
  const data: Record<string, unknown[]> = {};
  for (const table of REPLICATION_TABLE_ORDER) {
    try {
      const rows = sqliteDb.prepare(`SELECT * FROM ${table}`).all();
      data[table] = rows as unknown[];
    } catch {
      data[table] = [];
    }
  }

  const rawJson = JSON.stringify(data);
  const checksumSha256 = crypto.createHash('sha256').update(rawJson, 'utf8').digest('hex');

  return {
    version: '1.0.0',
    createdAt: new Date().toISOString(),
    source: 'sqlite',
    checksumSha256,
    data,
  };
}

/**
 * Restores a validated backup bundle into a PostgreSQL database with transaction safety.
 */
export async function restoreBackupToPostgres(
  pool: pg.Pool,
  bundle: BackupBundle
): Promise<DataMigrationReport> {
  const start = Date.now();

  // Verify bundle checksum
  const computedChecksum = crypto
    .createHash('sha256')
    .update(JSON.stringify(bundle.data), 'utf8')
    .digest('hex');

  if (computedChecksum !== bundle.checksumSha256) {
    throw new Error('Backup integrity validation failed: SHA-256 checksum mismatch.');
  }

  const transferredTables: Array<{ table: string; rowCount: number }> = [];
  let totalRows = 0;

  await withSystemTransaction(pool, async (client) => {
    // Disable triggers/constraints temporarily during initial restore if needed,
    // or insert in topological order
    for (const table of REPLICATION_TABLE_ORDER) {
      const rows = bundle.data[table] || [];
      if (rows.length === 0) {
        transferredTables.push({ table, rowCount: 0 });
        continue;
      }

      for (const row of rows) {
        const rowObj = row as Record<string, unknown>;
        const keys = Object.keys(rowObj);
        const values: unknown[] = [];

        // Type conversion for PG compatibility
        for (const k of keys) {
          let val = rowObj[k];
          // Boolean conversions (SQLite 0/1 to boolean)
          if (
            (k === 'is_platform_admin' ||
              k === 'require_approval_for_writes' ||
              k === 'allow_custom_egress' ||
              k === 'is_default' ||
              k === 'enabled' ||
              k === 'require_approval' ||
              k === 'consent_to_contact' ||
              k === 'active') &&
            typeof val === 'number'
          ) {
            val = val === 1;
          }
          values.push(val);
        }

        const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
        const query = `
          INSERT INTO ${table} (${keys.join(', ')})
          VALUES (${placeholders})
          ON CONFLICT DO NOTHING
        `;
        await client.query(query, values);
        totalRows++;
      }
      transferredTables.push({ table, rowCount: rows.length });
    }
  });

  return {
    transferredTables,
    totalRows,
    integrityVerified: true,
    durationMs: Date.now() - start,
  };
}
