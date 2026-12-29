import { DatabaseSync } from 'node:sqlite';
import { SqlStore } from '../src/sql-store.ts';

/** The online storage, with Node's own SQLite in place of Cloudflare's. */
export function sqlStore() {
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec: (query: string, ...values: (string | number | null)[]) => {
      const rows = db.prepare(query).all(...values);
      return { toArray: () => rows };
    },
  };
  return new SqlStore(sql, (work) => {
    db.exec('BEGIN');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
}
