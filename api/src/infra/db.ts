import mysql from 'mysql2/promise';

const dbHostRaw = process.env.CORDEL_FITNESS_DB_HOST;
const dbUser = process.env.CORDEL_FITNESS_DB_USER;
const dbPassword = process.env.CORDEL_FITNESS_DB_PASSWORD;
const dbName = process.env.CORDEL_FITNESS_DB_NAME;

if (!dbHostRaw || !dbUser || !dbPassword || !dbName) {
  throw new Error(
    'CORDEL_FITNESS_DB_HOST, _USER, _PASSWORD and _NAME environment variables are required',
  );
}

// HOST may be "host" or "host:port"; port defaults to 3306.
const [dbHost, dbPortRaw] = dbHostRaw.split(':');
const dbPort = dbPortRaw ? Number(dbPortRaw) : 3306;

export interface QueryResult<T = any> {
  rows: T[];
  rowCount: number;
  /** AUTO_INCREMENT id of the inserted row (0 for non-insert statements) */
  insertId: number;
}

// timezone 'Z': DATETIME columns are UTC by convention (docs/architecture.md)
// FOUND_ROWS: UPDATE rowCount counts matched rows (pg parity), not only changed rows
const pool = mysql.createPool({
  host: dbHost,
  port: dbPort,
  user: dbUser,
  password: dbPassword,
  database: dbName,
  timezone: 'Z',
  flags: ['+FOUND_ROWS'],
  connectionLimit: 10,
  // The connection has no TLS. Without this, a current mysql2 refuses the full password
  // exchange MySQL asks for after it restarts, and the API cannot reconnect. It is safe only
  // while the database is reachable from its private network alone; TLS would replace it.
  allowPublicKeyRetrieval: true,
});

/**
 * #3952 — the UTC session contract. Every `DATETIME` here is a UTC instant (docs/architecture.md),
 * and a column defaulting to `CURRENT_TIMESTAMP` (`billing_events.created_at`,
 * `payment_requests.created_at`, from which the 24-hour checkout deadline is derived) is written in
 * the *session's* time zone. mysql2's `timezone: 'Z'` only says how JS dates are converted; it does
 * not set the session, which inherits the server's `@@global.time_zone`. So every pooled connection
 * is put on UTC as the first command it runs, before any statement a caller issues on it, and a
 * connection that refuses is destroyed rather than handed out on the server's zone.
 */
export const UTC_SESSION_SQL = "SET time_zone = '+00:00'";

interface SessionConnection {
  query(sql: string, cb: (err: Error | null) => void): unknown;
  destroy(): void;
}

export function establishUtcSession(
  conn: SessionConnection,
  onError: (err: Error) => void = (err) => console.error({ err }, 'could not set the UTC session time zone'),
): void {
  conn.query(UTC_SESSION_SQL, (err) => {
    if (err) {
      onError(err);
      conn.destroy();
    }
  });
}

// The core pool emits `connection` once per new connection, before handing it to its first
// caller, so the SET is queued ahead of that caller's statement.
pool.pool.on('connection', (conn: SessionConnection) => establishUtcSession(conn));

async function run<T = any>(
  executor: mysql.Pool | mysql.PoolConnection,
  sql: string,
  params: any[] = [],
): Promise<QueryResult<T>> {
  const [result] = await executor.execute(sql, params);
  if (Array.isArray(result)) {
    return { rows: result as T[], rowCount: result.length, insertId: 0 };
  }
  const header = result as mysql.ResultSetHeader;
  return { rows: [], rowCount: header.affectedRows, insertId: header.insertId };
}

export interface Tx {
  query<T = any>(sql: string, params?: any[]): Promise<QueryResult<T>>;
}

/**
 * #3251 — work a writer needs done once, after every other statement of the transaction and
 * before it commits (a cart's status follows what the whole transaction left in it, not each step).
 * Keyed by the `Tx` object `db.transaction()` hands out; `false` means `tx` is not one (a pool or a
 * test connection), and the caller does the work at once.
 */
const preCommitHooks = new WeakMap<object, Array<() => Promise<void>>>();

export function beforeCommit(tx: object, hook: () => Promise<void>): boolean {
  const hooks = preCommitHooks.get(tx);
  if (!hooks) return false;
  hooks.push(hook);
  return true;
}

export const db = {
  query<T = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
    return run<T>(pool, sql, params);
  },

  /** Runs fn inside a transaction on a single connection. */
  async transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const conn = await pool.getConnection();
    let usable = true;
    try {
      await conn.beginTransaction();
      const tx: Tx = { query: (sql, params) => run(conn, sql, params ?? []) };
      const hooks: Array<() => Promise<void>> = [];
      preCommitHooks.set(tx, hooks);
      const result = await fn(tx);
      // A hook may register another (a cart sync that moves items touches a second cart).
      while (hooks.length > 0) await hooks.shift()!();
      preCommitHooks.delete(tx);
      await conn.commit();
      return result;
    } catch (err) {
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        // #4865: a lost connection fails its rollback too; the caller gets the error that came first.
        console.error({ err: rollbackErr }, 'could not roll back the transaction');
        usable = false;
      }
      throw err;
    } finally {
      // A connection that could not roll back is closed, which rolls it back.
      if (usable) conn.release(); else conn.destroy();
    }
  },

  /**
   * Runs fn while holding a MySQL named lock, waiting up to `waitSeconds` for it; false, without
   * running fn, when somebody else keeps it. The lock belongs to a connection of its own, so it
   * is freed when the process dies. The database's name is part of it: named locks are shared by
   * the whole server, which may hold more than one environment.
   */
  async withNamedLock(name: string, waitSeconds: number, fn: () => Promise<void>): Promise<boolean> {
    const conn = await pool.getConnection();
    let healthy = false;
    try {
      const { rows } = await run<{ ok: number | null }>(
        conn, "SELECT GET_LOCK(SHA1(CONCAT(DATABASE(), ':', ?)), ?) AS ok", [name, waitSeconds]);
      if (Number(rows[0]?.ok) !== 1) { healthy = true; return false; }
      try {
        await fn();
      } finally {
        await run(conn, "SELECT RELEASE_LOCK(SHA1(CONCAT(DATABASE(), ':', ?)))", [name]);
        healthy = true;
      }
      return true;
    } finally {
      // A connection that could not free its lock is closed, which frees it.
      if (healthy) conn.release(); else conn.destroy();
    }
  },

  end(): Promise<void> {
    return pool.end();
  },
};
