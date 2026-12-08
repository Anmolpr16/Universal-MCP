import pg from 'pg';
import type { TenantContext } from './db';

const { Pool } = pg;

export interface PgAdapterConfig {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean | object;
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
}

let activePool: pg.Pool | null = null;

export function resolvePgConfig(): PgAdapterConfig {
  const connectionString =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.MARCO_POLIT_DATABASE_URL;

  return {
    connectionString,
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || 'marco_polit_db',
    user: process.env.PGUSER || 'marco_polit_app',
    password: process.env.PGPASSWORD,
    ssl: process.env.PGSSLMODE === 'require' ? { rejectUnauthorized: false } : undefined,
    max: Number(process.env.PG_POOL_MAX || 20),
    idleTimeoutMillis: Number(process.env.PG_IDLE_TIMEOUT_MS || 30000),
    connectionTimeoutMillis: Number(process.env.PG_CONN_TIMEOUT_MS || 5000),
  };
}

export function getPgPool(customConfig?: PgAdapterConfig): pg.Pool {
  if (activePool && !customConfig) {
    return activePool;
  }
  const config = customConfig || resolvePgConfig();
  const pool = new Pool(config);

  pool.on('error', (err) => {
    // Prevent unhandled background pool errors from crashing process
    console.error('[PostgreSQL Pool Background Error]:', err.message);
  });

  if (!customConfig) {
    activePool = pool;
  }
  return pool;
}

export async function closePgPool(): Promise<void> {
  if (activePool) {
    await activePool.end();
    activePool = null;
  }
}

/**
 * Executes operations inside a tenant-scoped PostgreSQL transaction.
 * Automatically enforces Row-Level Security variables:
 * - app.current_user_id
 * - app.current_workspace_id
 */
export async function withTenantTransaction<T>(
  pool: pg.Pool,
  tenant: Pick<TenantContext, 'userId' | 'workspaceId'>,
  callback: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Set transaction-local RLS context variables
    await client.query('SELECT set_config($1, $2, true)', [
      'app.current_user_id',
      tenant.userId,
    ]);
    await client.query('SELECT set_config($1, $2, true)', [
      'app.current_workspace_id',
      tenant.workspaceId,
    ]);

    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore secondary rollback failures
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes operations in a system or operator context (e.g. migrations or platform-wide operator tasks).
 */
export async function withSystemTransaction<T>(
  pool: pg.Pool,
  callback: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore secondary rollback failures
    }
    throw err;
  } finally {
    client.release();
  }
}
