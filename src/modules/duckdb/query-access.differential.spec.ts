import * as duckdb from 'duckdb';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { collectSqlReferences, queryAccessError } from './sql-references';

// Differential test against DuckDB's own binder: a query the rule accepts must, once wrapped the way the server
// runs it, read only the account's own tables (judged on the unoptimized plan), and must bind in a database that
// holds only those tables whenever it binds in the full one.

const OWN = ['mia', 'mia_dos', 'àna', 'sqlite_master'];
const READABLE = ['mia', 'mia_dos', 'àna'];
const FOREIGN = ['ajena', 'tabla_ana', 'Àna', 'Mia_Tres', 'x.csv'];

const TEMPLATES = [
  'SELECT * FROM {T}',
  'WITH {T} AS (SELECT * FROM {T}) SELECT * FROM {T}',
  'SELECT * FROM (WITH {T} AS (SELECT * FROM {T}) SELECT * FROM {T})',
  'SELECT * FROM {T} WHERE EXISTS (WITH {T} AS (SELECT 1) SELECT 1 FROM {T})',
  'SELECT a.*, (WITH {T} AS (SELECT 1 AS x) SELECT x FROM {T}) AS y FROM {T} a',
  "WITH a AS (SELECT * FROM {T}), {T} AS (SELECT 'x' AS v) SELECT * FROM a",
  "WITH {T} AS (SELECT 'x' AS v), a AS (SELECT * FROM {T}) SELECT * FROM a",
  'WITH RECURSIVE {T}(v) AS (SELECT v FROM {T} UNION ALL SELECT v FROM {T} WHERE false) SELECT * FROM {T}',
  'WITH RECURSIVE {T}(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM {T} WHERE n < 3) SELECT * FROM {T}',
  'WITH RECURSIVE {T} AS (SELECT * FROM {T}) SELECT * FROM {T}',
  "WITH RECURSIVE {T}(v) AS (SELECT 'a' EXCEPT SELECT v FROM {T}) SELECT * FROM {T}",
  "WITH RECURSIVE {T}(v) AS (WITH s AS (SELECT * FROM {T}) SELECT 'a' UNION ALL SELECT s.v FROM {T}, s WHERE false) SELECT * FROM {T}",
  "WITH RECURSIVE {T}(v) AS (SELECT 'a' UNION ALL SELECT 'b' UNION ALL SELECT v FROM {T} WHERE false) SELECT * FROM {T}",
  "WITH RECURSIVE r(v) AS (SELECT 'a' UNION ALL (WITH {T} AS (SELECT * FROM r) SELECT v FROM {T} WHERE false)) SELECT * FROM r",
  "(WITH {T} AS (SELECT 'x' AS v) SELECT * FROM {T}) UNION ALL SELECT * FROM {T}",
  'WITH {T} AS MATERIALIZED (SELECT * FROM {T}) SELECT * FROM {T}',
  "WITH a AS MATERIALIZED (SELECT * FROM {T}), {T} AS MATERIALIZED (SELECT 'x' AS v) SELECT * FROM a",
  "WITH {T} AS MATERIALIZED (SELECT 'x' AS v) SELECT * FROM {T}",
  'SELECT * FROM mia ORDER BY (SELECT count(*) FROM {T})',
  'SELECT * FROM mia, LATERAL (SELECT * FROM {T}) x',
  "SELECT * FROM (PIVOT {T} ON v IN ('a') USING count(*))",
  'SELECT * FROM main.{T}',
  `WITH "_node_1" AS (WITH {T} AS (SELECT 'x' AS v) SELECT * FROM {T}) SELECT * FROM "_node_1", {T}`,
  `WITH "_node_1" AS (WITH {T} AS (SELECT 'x' AS v) SELECT * FROM {T}) SELECT * FROM "_node_1"`,
  'WITH x AS (SELECT * FROM mia) SELECT * FROM x JOIN {T} ON true',
  'SELECT * FROM mia WHERE v IN (SELECT v FROM {T})',
  'SELECT v FROM mia UNION SELECT v FROM {T}',
  'FROM {T}',
  'TABLE {T}',
  'SELECT * FROM mia WHERE v = (WITH {T} AS (SELECT * FROM {T}) SELECT max(v) FROM {T})',
  'WITH {T} AS (SELECT * FROM mia) SELECT * FROM {T} WHERE v IN (SELECT v FROM {T})',
  'SELECT (SELECT list(v) FROM {T}) AS l',
];

// The frontend shapes A to K of the service spec. Own tables: ventas, t and _node_j_js, plus the two names of shape J.
const FRONTEND_SHAPES = [
  'SELECT * FROM "ventas"',
  `SELECT "product", "region" FROM "ventas" WHERE "product" IN ('x', 'y') AND "quantity" BETWEEN 1 AND 5 ORDER BY "product" asc`,
  'WITH "_node_1" AS (SELECT * FROM "ventas") SELECT "region", SUM("revenue") AS "sum_v" FROM "_node_1" GROUP BY "region"',
  `WITH "_node_2" AS (WITH "_node_1" AS (SELECT * FROM "ventas") SELECT DISTINCT * FROM "_node_1") SELECT * FROM "_node_2" WHERE "region" ILIKE '%a%'`,
  'WITH "_node_b" AS (WITH "_node_x" AS (SELECT * FROM "t") SELECT * FROM "_node_x"), "_node_c" AS (WITH "_node_x" AS (SELECT * FROM "t") SELECT * FROM "_node_x" WHERE "quantity" > 0) SELECT "_node_b"."quantity", "_node_c"."revenue" AS "v_right" FROM "_node_b" LEFT JOIN "_node_c" ON "_node_b"."quantity" = "_node_c"."quantity"',
  'WITH "_node_j" AS (SELECT * FROM "_node_j_js") SELECT * FROM "_node_j"',
  'SELECT * FROM "_node_j_js"',
  'SELECT CAST("region" AS VARCHAR) AS v, COUNT(*) AS n FROM (WITH "_node_1" AS (SELECT * FROM "t") SELECT * FROM "_node_1") AS _s WHERE "region" IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT 501',
  'SELECT MIN("price") AS lo, MAX("price") AS hi, COUNT(DISTINCT "price") AS d FROM (WITH "_node_1" AS (SELECT * FROM "t") SELECT * FROM "_node_1") AS _s',
  '\n  SELECT COUNT(*) - COUNT("price") as null_count, COUNT(DISTINCT "price") as distinct_count FROM "t"  ',
  'SELECT n FROM (SELECT (SELECT MIN("price") FROM "t") AS lo, COUNT(*) AS n FROM "t") ORDER BY 1',
  'WITH "_node_1" AS (SELECT * FROM "ventas"), "_node_2" AS (SELECT * FROM "t") SELECT * FROM "_node_1" a JOIN "_node_2" b ON a.quantity = b.quantity',
  'SELECT a.quantity, (SELECT MAX(price) FROM t) m, ROW_NUMBER() OVER (PARTITION BY a.region ORDER BY a.price) rn FROM ventas a, t WHERE a.quantity IN (SELECT quantity FROM t) UNION ALL SELECT 1, 2, 3',
  'SELECT * FROM "Nombre del juego"',
  'SELECT * FROM "a""b"',
  'SELECT * FROM "VENTAS"',
  'select * from Ventas',
  'WITH "_node_j_js" AS (SELECT 1 AS z) SELECT * FROM "_node_j_js"',
];

const FRONTEND_OWN = ['ventas', 't', '_node_j_js', 'Nombre del juego', 'a"b'];

const quoteId = (name: string) => `"${name.replace(/"/g, '""')}"`;
const quoteText = (text: string) => `'${text.replace(/'/g, "''")}'`;

interface Db {
  db: duckdb.Database;
  run(sql: string): Promise<void>;
  all(sql: string): Promise<Record<string, unknown>[]>;
}

function open(): Db {
  const db = new duckdb.Database(':memory:', {
    autoinstall_known_extensions: 'false',
    autoload_known_extensions: 'false',
  });
  const conn = db.connect();
  return {
    db,
    run: (sql) =>
      new Promise((resolve, reject) =>
        conn.run(sql, (err) => (err ? reject(err) : resolve())),
      ),
    all: (sql) =>
      new Promise((resolve, reject) =>
        conn.all(sql, (err, rows) =>
          err ? reject(err) : resolve(rows as Record<string, unknown>[]),
        ),
      ),
  };
}

interface Plan {
  binds: boolean;
  /** Every read of the plan that is not a seq_scan of a readable own table. */
  bad: string[];
}

async function plan(d: Db, sql: string): Promise<Plan> {
  let rows: Record<string, unknown>[];
  try {
    rows = await d.all(`SELECT json_serialize_plan(${quoteText(sql)}) AS j`);
  } catch {
    return { binds: false, bad: [] };
  }
  const parsed = JSON.parse(String(rows[0]['j'])) as Record<string, unknown>;
  if (parsed['error']) {
    const message = String(parsed['error_message']);
    // The plan bound but holds an operator the serializer cannot write (a file reader): it reads something unknown.
    if (/not implemented|serializ/i.test(message)) {
      return { binds: true, bad: [`unserializable: ${message}`] };
    }
    return { binds: false, bad: [] };
  }
  const bad: string[] = [];
  (function walk(value: unknown): void {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (node['type'] === 'LOGICAL_GET') {
      const table = (node['function_data'] as Record<string, unknown>)?.[
        'table'
      ];
      if (
        node['name'] !== 'seq_scan' ||
        typeof table !== 'string' ||
        !READABLE.includes(table)
      ) {
        bad.push(`${String(node['name'])}:${String(table)}`);
      }
    }
    Object.values(node).forEach(walk);
  })(parsed);
  return { binds: true, bad };
}

describe('access rule against DuckDB binder', () => {
  let world: Db;
  let shadow: Db;
  let dir: string;
  let up: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vistrace-differential-'));
    up = path.join(dir, 'up');
    fs.mkdirSync(up);
    fs.writeFileSync(path.join(up, 'ajena.csv'), 'v\nARCHIVO_SECRETO\n');

    world = open();
    for (const name of [...OWN, ...FOREIGN]) {
      await world.run(
        `CREATE TABLE ${quoteId(name)} AS SELECT ${quoteText(`DATO_${name}`)} AS v`,
      );
    }
    await world.run(
      `SET allowed_directories = [${quoteText(up.replace(/\\/g, '/'))}]`,
    );
    await world.run('SET enable_external_access = false');
    await world.run('SET lock_configuration = true');

    shadow = open();
    for (const name of OWN) {
      await shadow.run(`CREATE TABLE ${quoteId(name)} (v VARCHAR)`);
    }
    await shadow.run('SET enable_external_access = false');
    await shadow.run('SET lock_configuration = true');
  });

  afterAll(async () => {
    for (const d of [world, shadow]) {
      await new Promise<void>((resolve) => d.db.close(() => resolve()));
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const verdict = async (sql: string, own: string[]) => {
    const rows = await world.all(
      `SELECT json_serialize_sql(${quoteText(`${sql}\n`)}) AS j`,
    );
    return queryAccessError(collectSqlReferences(String(rows[0]['j'])), own);
  };

  it('accepts only queries that read own tables, in the wrapped form the server runs', async () => {
    const targets = [
      'ajena',
      '"AJENA"',
      '"Àna"',
      'duckdb_tables',
      'pg_class',
      `'${up}/ajena.csv'`,
      `"${up}/ajena.csv"`,
      `'${up}/*.csv'`,
      'duckdb_settings',
      '"Mia_Tres"',
    ];
    let refused = 0;
    const accepted: string[] = [];
    const leaks: string[] = [];
    const notBound: string[] = [];
    for (const template of TEMPLATES) {
      for (const target of targets) {
        const sql = template.split('{T}').join(target);
        if ((await verdict(sql, OWN)) !== null) {
          refused++;
          continue;
        }
        accepted.push(sql);
        const wrapped = `SELECT * FROM (${sql}) AS _q LIMIT 250`;
        const inWorld = await plan(world, wrapped);
        const inShadow = await plan(shadow, wrapped);
        if (!inWorld.binds) notBound.push(sql);
        for (const read of [...inWorld.bad, ...inShadow.bad]) {
          leaks.push(`${sql} -> ${read}`);
        }
        if (inWorld.binds && !inShadow.binds) {
          leaks.push(`${sql} -> binds in world only`);
        }
      }
    }
    expect(leaks).toEqual([]);
    // Sanity counts for this exact setup. If they differ, sql-references.ts is not the reference port.
    expect(refused).toBe(250);
    expect(accepted).toHaveLength(70);
    expect(notBound).toEqual([]);
  });

  it.each(['ajena', 'duckdb_columns', 'pg_class'])(
    'refuses the trailing no-break space attack on %s',
    async (target) => {
      const sql = `WITH "${target}\u00a0" AS (SELECT 1 AS v) SELECT * FROM ${target}\u00a0`;
      expect(await verdict(sql, OWN)).not.toBeNull();
    },
  );

  it.each(FRONTEND_SHAPES)('accepts the frontend shape %j', async (sql) => {
    expect(await verdict(sql, FRONTEND_OWN)).toBeNull();
  });
});
