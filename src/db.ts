import { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';
import { mkdir, readFile } from 'node:fs/promises';

export interface Query {
  query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export async function openDatabase(
  url: string | null | undefined = process.env.DATABASE_URL,
  path = process.env.LOCAL_DB ?? '.local/db',
) {
  const migration = await readFile(new URL('../db/001.sql', import.meta.url), 'utf8');
  if (!url) {
    if (path !== ':memory:') await mkdir(path, { recursive: true });
    const db = new PGlite(path === ':memory:' ? undefined : path);
    await db.exec(migration);
    return {
      query: db.query.bind(db) as Query['query'],
      transaction: <T>(fn: (tx: Query) => Promise<T>) => db.transaction(fn),
      close: () => db.close(),
    };
  }
  const pool = new Pool({ connectionString: url });
  await pool.query(migration);
  return {
    query: pool.query.bind(pool) as Query['query'],
    async transaction<T>(fn: (tx: Query) => Promise<T>) {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const result = await fn(connection);
        await connection.query('COMMIT');
        return result;
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
    close: () => pool.end(),
  };
}
export type Database = Awaited<ReturnType<typeof openDatabase>>;
