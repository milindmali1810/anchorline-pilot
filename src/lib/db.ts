// Database access (owner: Director). HTTP driver for single statements, WebSocket Pool for
// interactive transactions. Node ≥22 provides a global WebSocket, so no `ws` shim is needed.
import { neon, Pool, type PoolClient } from "@neondatabase/serverless";

function url(): string {
  const u = process.env.DATABASE_URL;
  if (!u) throw new Error("DATABASE_URL is not set");
  return u;
}

let _sql: ReturnType<typeof neon> | null = null;
/** Tagged-template query: await sql`select * from t where id = ${id}` (parameterised, injection-safe). */
export function sql() {
  if (!_sql) _sql = neon(url(), { fetchOptions: { cache: "no-store" } });
  return _sql;
}

/** Parameterised query with a text statement: q('select $1::int', [1]). */
export async function q<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await withRetry(() => sql().query(text, params))) as T[];
}

/** Interactive transaction. Use for anything that reads-then-writes shared state. */
export async function withTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: url(), connectionTimeoutMillis: 15000 });
  const client = await withRetry(() => pool.connect());
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

/** Neon free compute may be suspended; the first call can take a few hundred ms or fail transiently. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 400 * 2 ** i));
    }
  }
  throw last;
}
