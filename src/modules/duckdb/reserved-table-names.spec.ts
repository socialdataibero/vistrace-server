import * as duckdb from 'duckdb';
import {
  isReservedTableName,
  RESERVED_SYSTEM_VIEW_NAMES,
} from './reserved-table-names';

describe('reserved table names', () => {
  // If this block fails, DuckDB was upgraded: re-run the fallback probe (R2/fallback.cjs of the security work)
  // and update RESERVED_SYSTEM_VIEW_NAMES.
  describe('upgrade tripwire', () => {
    const db = new duckdb.Database(':memory:');
    const conn = db.connect();
    afterAll(() => new Promise<void>((resolve) => db.close(() => resolve())));

    const all = (sql: string) =>
      new Promise<Record<string, unknown>[]>((resolve, reject) =>
        conn.all(sql, (err, rows) =>
          err ? reject(err) : resolve(rows as Record<string, unknown>[]),
        ),
      );

    it('lists exactly the internal views of main and pg_catalog', async () => {
      const rows = await all(
        "SELECT DISTINCT lower(view_name) AS n FROM duckdb_views() WHERE internal AND schema_name IN ('main', 'pg_catalog') ORDER BY 1",
      );
      expect(rows.map((r) => r['n'])).toEqual(
        [...RESERVED_SYSTEM_VIEW_NAMES].sort(),
      );
    });

    it.each([...RESERVED_SYSTEM_VIEW_NAMES])(
      'binds %s as a bare name when main has no such table',
      async (name) => {
        await expect(
          all(`SELECT * FROM "${name}" LIMIT 0`),
        ).resolves.toBeDefined();
      },
    );
  });

  describe('isReservedTableName', () => {
    it.each([
      'sqlite_master',
      'SQLITE_MASTER',
      'Pg_Class',
      'duckdb_tables',
      'pragma_database_list',
      '/x/uploads/*.csv',
      '*.csv',
      'a\\b',
      'x?',
      '[ab]',
      '{a,b}',
      's3://b/k',
    ])('is true for %j', (name) => {
      expect(isReservedTableName(name)).toBe(true);
    });

    it.each([
      'sqlite_master_1',
      'ventas',
      'tables',
      'columns',
      'views',
      'x.csv',
      'ventas.2024',
      'mi tabla',
      '_node_abc_js',
      'Año',
    ])('is false for %j', (name) => {
      expect(isReservedTableName(name)).toBe(false);
    });
  });
});
