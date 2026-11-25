import { BadRequestException } from '@nestjs/common';
import * as duckdb from 'duckdb';
import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';
import { DENIED_FUNCTION_NAMES, findDeniedFunctions } from './denied-functions';

const openPlain = () => {
  const db = new duckdb.Database(':memory:');
  const conn = db.connect();
  const all = (sql: string) =>
    new Promise<Record<string, unknown>[]>((resolve, reject) =>
      conn.all(sql, (err, rows) =>
        err ? reject(err) : resolve(rows as Record<string, unknown>[]),
      ),
    );
  const close = () => new Promise<void>((resolve) => db.close(() => resolve()));
  return { all, close };
};

describe('findDeniedFunctions', () => {
  const plain = openPlain();
  afterAll(() => plain.close());

  const denied = async (sql: string) => {
    const rows = await plain.all(
      `SELECT json_serialize_sql('${sql.replace(/'/g, "''")}') AS j`,
    );
    return findDeniedFunctions(String(rows[0]['j']));
  };

  it.each([
    "SELECT current_setting('threads')",
    `SELECT "CURRENT_SETTING"('threads') OVER ()`,
    "SELECT ('temp_directory').current_setting()",
    "SELECT system.main.current_setting('threads')",
    "SELECT list_transform([1], x -> current_setting('threads'))",
    "SELECT 1 FROM t ORDER BY current_setting('threads')",
    "WITH a AS (SELECT current_setting('threads') v) SELECT * FROM a",
  ])('finds current_setting in %s', async (sql) => {
    expect(await denied(sql)).toEqual(['current_setting']);
  });

  it('finds json_serialize_plan', async () => {
    expect(await denied("SELECT json_serialize_plan('SELECT 1')")).toEqual([
      'json_serialize_plan',
    ]);
  });

  it('finds the four macros that read the catalog', async () => {
    expect(
      await denied(
        "SELECT pg_get_constraintdef(0), pg_get_viewdef(0), format_type(0, 0), get_block_size('memory')",
      ),
    ).toEqual([
      'pg_get_constraintdef',
      'pg_get_viewdef',
      'format_type',
      'get_block_size',
    ]);
  });

  it('finds setseed', async () => {
    expect(await denied('SELECT setseed(0.5)')).toEqual(['setseed']);
  });

  it('finds current_query', async () => {
    // In the publish COPY, the query text holds the server's uploads path.
    expect(await denied('SELECT current_query() AS q')).toEqual([
      'current_query',
    ]);
  });

  it('allows the functions kept on purpose', async () => {
    expect(
      await denied(
        'SELECT version(), current_database(), current_schema(), stats(1)',
      ),
    ).toEqual([]);
    expect(await denied("SELECT upper('a')")).toEqual([]);
  });

  it('returns [] when the text is not JSON', () => {
    expect(findDeniedFunctions('not json')).toEqual([]);
  });

  it('finds a denied function at any depth, without running out of stack', () => {
    // A recursive walk overflowed near 2000 levels and then found nothing; DuckDB's own limit sits close to that.
    const levels = 100000;
    const call = (name: string) =>
      `{"class":"FUNCTION","type":"FUNCTION","function_name":"${name}","children":[`;
    const serialized =
      '{"error":false,"statements":[{"node":{"type":"SELECT_NODE","cte_map":{"map":[]},"select_list":[' +
      call('lower').repeat(levels) +
      call('current_setting') +
      ']}'.repeat(levels + 1) +
      ']}}]}';
    expect(findDeniedFunctions(serialized)).toEqual(['current_setting']);
  });

  it('does not match a function name written inside a string', async () => {
    expect(
      await denied(
        `SELECT '"function_name":"getenv"' AS a, '\\"function_name\\":\\"getenv\\"' AS b`,
      ),
    ).toEqual([]);
  });
});

describe('assertQueryAccess: denied functions', () => {
  let m: MemoryService;
  beforeEach(async () => {
    m = await createMemoryService({ lockDown: true });
    await m.run("CREATE TABLE tabla_ana AS SELECT 'secreto' AS dato");
    m.setOwners('tabla_ana', ['ana']);
  });
  afterEach(() => m.close());

  it.each([
    [
      "SELECT current_setting('allowed_directories') AS carpetas",
      'current_setting',
    ],
    ["SELECT current_setting('temp_directory') AS temporal", 'current_setting'],
    ["SELECT getenv('VT_SECRETO_SENUELO') AS valor", 'getenv'],
    [
      "SELECT json_serialize_plan('SELECT * FROM tabla_ana')",
      'json_serialize_plan',
    ],
    ['SELECT pg_get_constraintdef(0)', 'pg_get_constraintdef'],
    ['SELECT current_query() AS q', 'current_query'],
  ])('refuses %s', async (sql, name) => {
    const result = m.service.assertQueryAccess(sql, 'beto');
    await expect(result).rejects.toBeInstanceOf(BadRequestException);
    await expect(result).rejects.toMatchObject({
      message: `Consulta no permitida: ${name}`,
    });
  });

  it('parses the serialized query only once', async () => {
    const parse = jest.spyOn(JSON, 'parse');
    try {
      await m.service.assertQueryAccess(
        "SELECT dato FROM tabla_ana WHERE dato = 'x'",
        'ana',
      );
      const ofQuery = parse.mock.calls.filter(
        ([text]) => typeof text === 'string' && text.includes('"statements"'),
      );
      expect(ofQuery).toHaveLength(1);
    } finally {
      parse.mockRestore();
    }
  });

  it('still accepts version(), current_database() and current_schema() (i13)', async () => {
    await expect(
      m.service.assertQueryAccess(
        'SELECT version() AS v, current_database() AS db, current_schema() AS s',
        'beto',
      ),
    ).resolves.toBeUndefined();
  });
});

describe('denied functions: upgrade tripwire', () => {
  // If this block fails, DuckDB was upgraded. Re-run t10_contextos2.cjs, the adversarial set and the fuzzers of the
  // "nombres" lab, and R2/nbsp-cola.cjs of the security work, before changing this value.
  const plain = openPlain();
  afterAll(() => plain.close());

  it('runs on DuckDB 1.4.4', async () => {
    const rows = await plain.all('SELECT version() AS v');
    expect(rows[0]['v']).toBe('v1.4.4');
  });

  it('denies every built-in macro whose body reads a table', async () => {
    const rows = await plain.all(
      "SELECT DISTINCT function_name FROM duckdb_functions() WHERE function_type = 'macro' AND regexp_matches(macro_definition, '\\bFROM\\b', 'i')",
    );
    const names = rows.map((r) => String(r['function_name']));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names)
      expect(DENIED_FUNCTION_NAMES.has(name)).toBe(true);
  });
});
