import * as duckdb from 'duckdb';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DuckdbService } from '../src/modules/duckdb/duckdb.service';

export interface MemoryService {
  service: DuckdbService;
  /** Fresh folder that plays the backend's working directory (holds uploads/). */
  dir: string;
  uploads: string;
  run(sql: string): Promise<void>;
  all(sql: string): Promise<Record<string, unknown>[]>;
  setOwners(table: string, owners: string[]): void;
  close(): Promise<void>;
}

/**
 * A DuckdbService on a :memory: database, with process.cwd() moved to a fresh temporary folder until close().
 * onModuleInit is never called, so data/vistrace.db is never opened. DuckDB's home, extension and repository
 * folders point inside that folder, so no test writes to the real home folder or downloads anything.
 * lockDown applies the real lockDownDatabase().
 */
export async function createMemoryService(
  options: { lockDown?: boolean } = {},
): Promise<MemoryService> {
  const previous = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vistrace-duckdb-'));
  process.chdir(dir);
  const uploads = path.join(dir, 'uploads');
  fs.mkdirSync(uploads, { recursive: true });
  const service = new DuckdbService();
  const db = new duckdb.Database(':memory:');
  const conn = db.connect();
  const internals = service as unknown as {
    db: duckdb.Database;
    conn: duckdb.Connection;
    tableMeta: Map<string, { owners?: string[] }>;
    lockDownDatabase(): Promise<void>;
  };
  internals.db = db;
  internals.conn = conn;
  const run = (sql: string) =>
    new Promise<void>((resolve, reject) =>
      conn.run(sql, (err) => (err ? reject(err) : resolve())),
    );
  const all = (sql: string) =>
    new Promise<Record<string, unknown>[]>((resolve, reject) =>
      conn.all(sql, (err, rows) =>
        err ? reject(err) : resolve(rows as Record<string, unknown>[]),
      ),
    );
  const home = path.join(dir, 'duckdb-home');
  await run(`SET home_directory = '${home}'`);
  await run(`SET extension_directory = '${path.join(home, 'extensions')}'`);
  await run(
    `SET custom_extension_repository = '${path.join(home, 'no-repository')}'`,
  );
  if (options.lockDown) await internals.lockDownDatabase();
  return {
    service,
    dir,
    uploads,
    run,
    all,
    setOwners: (table, owners) => internals.tableMeta.set(table, { owners }),
    close: async () => {
      await new Promise<void>((resolve) => db.close(() => resolve()));
      process.chdir(previous);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
