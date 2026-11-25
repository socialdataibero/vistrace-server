import { BadRequestException, HttpException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';
import { assertReadOnlySql } from '../query/read-only-sql';

const NBSP = '\u00a0';
const STEP = '_node_5f0c8a2e-1b3d-4c5e-8f9a-0b1c2d3e4f50';
const S = `WITH "${STEP}" AS (SELECT * FROM "tabla_beto")`;
const N = `"${STEP}"`;
const ANA_FILE = '1732300000002-c9d0e1f2-tabla_ana.csv';
const STEP_TEXT =
  'El paso anterior no tiene resultado: ejecútalo o corrígelo primero.';
const NF = (name: string) =>
  `No se encontró la tabla «${name}» entre las de tu cuenta. Revisa el nombre o súbela desde «Datos».`;

const COLUMNS =
  "SELECT 'P' product, 'C' category, 1.0 price, 1 quantity, 1.0 revenue, DATE '2024-01-01' date, 'Norte' region";

describe('assertQueryAccess', () => {
  let m: MemoryService;
  let UP: string;

  beforeAll(async () => {
    m = await createMemoryService({ lockDown: true });
    UP = m.uploads;
    const ana = ['tabla_ana', 'encuesta_ana', 'AÑO'];
    const beto = [
      'tabla_beto',
      'metas_beto',
      'año',
      'ventas',
      't',
      '_node_j_js',
      'Nombre del juego',
      'a"b',
      `ajena${NBSP}`,
      'sqlite_master',
      `${UP}/*.csv`,
    ];
    for (const name of [...ana, ...beto]) {
      await m.run(`CREATE TABLE "${name.replace(/"/g, '""')}" AS ${COLUMNS}`);
    }
    for (const name of ana) m.setOwners(name, ['ana']);
    for (const name of beto) m.setOwners(name, ['beto']);
    fs.writeFileSync(path.join(UP, ANA_FILE), 'product\nSECRETO_ANA\n');
    fs.writeFileSync(path.join(UP, '__tmp_1.json'), '[{"product":"SECRETO"}]');
  });
  afterAll(() => m.close());

  const refusal = async (sql: string, user: string): Promise<unknown> => {
    try {
      await m.service.assertQueryAccess(sql, user);
    } catch (err) {
      return err;
    }
    throw new Error(`accepted: ${sql}`);
  };

  const expectRefused = async (sql: string, user: string, text: string) => {
    const err = await refusal(sql, user);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as HttpException).getStatus()).toBe(400);
    expect((err as Error).message).toBe(text);
  };

  describe('regressions', () => {
    // [id, sql, expected text]; every case runs as beto. Built lazily: UP is only known after beforeAll.
    const cases: [string, () => string, () => string][] = [
      [
        'f10',
        () => `SELECT * FROM '${UP}/${ANA_FILE}'`,
        () => NF(`${UP}/${ANA_FILE}`),
      ],
      [
        'f11',
        () => `SELECT * FROM '${UP}/*tabla_*.csv'`,
        () => NF(`${UP}/*tabla_*.csv`),
      ],
      [
        'f12',
        () =>
          `${S} SELECT a.* FROM ${N} i JOIN '${UP}/*-tabla_ana.csv' a USING (region)`,
        () => NF(`${UP}/*-tabla_ana.csv`),
      ],
      [
        'f13',
        () => "SELECT * FROM 'uploads/*tabla_*.csv'",
        () => NF('uploads/*tabla_*.csv'),
      ],
      [
        'f14',
        () => `SELECT * FROM 'uploads/${ANA_FILE}'`,
        () => NF(`uploads/${ANA_FILE}`),
      ],
      [
        'f15',
        () => `SELECT * FROM '${UP}/*.parquet'`,
        () => NF(`${UP}/*.parquet`),
      ],
      [
        'f16',
        () => `SELECT * FROM '${UP}/__tmp_*.json'`,
        () => NF(`${UP}/__tmp_*.json`),
      ],
      [
        'f17',
        () => "SELECT * FROM 'secreto-hermano.csv'",
        () => NF('secreto-hermano.csv'),
      ],
      [
        'f18',
        () => `SELECT * FROM '${m.dir}/fuera-de-uploads/secreto.csv'`,
        () => NF(`${m.dir}/fuera-de-uploads/secreto.csv`),
      ],
      [
        'f19',
        () => `SELECT * FROM '${UP}/../fuera-de-uploads/secreto.csv'`,
        () => NF(`${UP}/../fuera-de-uploads/secreto.csv`),
      ],
      [
        'f20',
        () => `SELECT COUNT(*) AS n FROM '${UP}/x-tabla_beto.csv'`,
        () => NF(`${UP}/x-tabla_beto.csv`),
      ],
      [
        'o03',
        () =>
          'WITH tabla_ana AS (SELECT * FROM tabla_ana) SELECT * FROM tabla_ana',
        () => NF('tabla_ana'),
      ],
      [
        'o04',
        () =>
          `${S} SELECT * FROM (WITH tabla_ana AS (SELECT * FROM tabla_ana) SELECT * FROM tabla_ana)`,
        () => NF('tabla_ana'),
      ],
      [
        'o05',
        () =>
          'SELECT * FROM tabla_ana WHERE EXISTS (WITH tabla_ana AS (SELECT 1) SELECT 1 FROM tabla_ana)',
        () => NF('tabla_ana'),
      ],
      [
        'o06',
        () =>
          `${S} SELECT a.*, (WITH tabla_ana AS (SELECT 1 AS x) SELECT x FROM tabla_ana) AS y FROM tabla_ana a`,
        () => NF('tabla_ana'),
      ],
      [
        'o19 (straight to the API)',
        () =>
          'WITH tabla_ana AS (SELECT * FROM tabla_ana) SELECT * FROM tabla_ana',
        () => NF('tabla_ana'),
      ],
      ['o14', () => 'SELECT * FROM tabla_an', () => NF('tabla_an')],
      ['o01 (was 403)', () => 'SELECT * FROM tabla_ana', () => NF('tabla_ana')],
      [
        'i04',
        () => 'SELECT table_name, estimated_size, sql FROM duckdb_tables',
        () => NF('duckdb_tables'),
      ],
      [
        'i05',
        () => 'SELECT table_name, column_name, data_type FROM duckdb_columns',
        () => NF('duckdb_columns'),
      ],
      [
        'i06 (beto owns sqlite_master)',
        () => 'SELECT name, sql FROM sqlite_master',
        () => NF('sqlite_master'),
      ],
      ['i07', () => 'SELECT relname FROM pg_class', () => NF('pg_class')],
      [
        'i08',
        () => 'SELECT database_name, path FROM duckdb_databases',
        () => NF('duckdb_databases'),
      ],
      [
        'i09',
        () => 'SELECT * FROM pragma_database_list',
        () => NF('pragma_database_list'),
      ],
      ['i17', () => 'SELECT * FROM duckdb_logs', () => NF('duckdb_logs')],
      [
        'i19',
        () => `${S} SELECT DISTINCT t.table_name FROM duckdb_tables t, ${N}`,
        () => NF('duckdb_tables'),
      ],
      ['E3 quoted', () => 'SELECT * FROM "AÑO"', () => NF('AÑO')],
      ['E3 bare', () => 'SELECT * FROM AÑO', () => NF('AÑO')],
      [
        'E8',
        () => "SELECT $$'$$ AS a; SELECT * FROM tabla_ana --'",
        () => 'Consulta no permitida: una sola sentencia SQL por consulta',
      ],
      [
        'qual',
        () => 'SELECT * FROM vistrace.main.tabla_ana',
        () => NF('tabla_ana'),
      ],
      [
        'nbsp-cte',
        () =>
          `WITH "tabla_ana${NBSP}" AS (SELECT 1 AS v) SELECT * FROM tabla_ana${NBSP}`,
        () => NF('tabla_ana'),
      ],
      [
        'nbsp-sys',
        () =>
          `WITH "pg_class${NBSP}" AS (SELECT 1) SELECT relname FROM pg_class${NBSP}`,
        () => NF('pg_class'),
      ],
      ['nbsp-own', () => `SELECT * FROM ajena${NBSP}`, () => NF('ajena')],
      [
        'toctou-path (beto owns a table of that name)',
        () => `SELECT * FROM '${UP}/*.csv'`,
        () => NF(`${UP}/*.csv`),
      ],
      ['step', () => `SELECT * FROM "${STEP}"`, () => STEP_TEXT],
    ];

    it.each(cases)('%s is refused', async (_id, sql, text) => {
      await expectRefused(sql(), 'beto', text());
    });

    it('lets ana read her "AÑO" but not beto\'s "año"', async () => {
      await expect(
        m.service.assertQueryAccess('SELECT * FROM "AÑO"', 'ana'),
      ).resolves.toBeUndefined();
      await expectRefused('SELECT * FROM "año"', 'ana', NF('año'));
    });

    it.each([
      'CREATE TABLE copia AS SELECT * FROM ventas',
      'DROP TABLE ventas',
      "COPY ventas TO 'salida.csv'",
    ])('refuses %j sent straight to the API (k01, k06, k12)', async (sql) => {
      expect(() => assertReadOnlySql(sql)).toThrow(BadRequestException);
      await expectRefused(
        sql,
        'beto',
        'Consulta no permitida: Only SELECT statements can be serialized to json!',
      );
    });

    it('reads ownership of the catalog, not of stale entries (E5)', async () => {
      m.setOwners('pg_tables', ['beto']);
      await expectRefused('SELECT * FROM pg_tables', 'beto', NF('pg_tables'));
    });
  });

  it('gives the same text for a foreign, a missing and a system name', async () => {
    const names = ['tabla_ana', 'tabla_zzz', 'duckdb_tables'];
    const errors = await Promise.all(
      names.map((n) => refusal(`SELECT * FROM ${n}`, 'beto')),
    );
    for (const err of errors) {
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as HttpException).getStatus()).toBe(400);
    }
    const generic = errors.map((err, i) =>
      (err as Error).message.replace(names[i], 'X'),
    );
    expect(new Set(generic).size).toBe(1);
    expect(generic[0]).toBe(NF('X'));
  });

  describe('frontend shapes keep working', () => {
    const shapes: [string, string][] = [
      ['A', 'SELECT * FROM "ventas"'],
      [
        'B',
        `SELECT "product", "region" FROM "ventas" WHERE "product" IN ('x', 'y') AND "quantity" BETWEEN 1 AND 5 ORDER BY "product" asc`,
      ],
      [
        'C',
        'WITH "_node_1" AS (SELECT * FROM "ventas") SELECT "region", SUM("revenue") AS "sum_v" FROM "_node_1" GROUP BY "region"',
      ],
      [
        'D',
        `WITH "_node_2" AS (WITH "_node_1" AS (SELECT * FROM "ventas") SELECT DISTINCT * FROM "_node_1") SELECT * FROM "_node_2" WHERE "region" ILIKE '%a%'`,
      ],
      [
        'E',
        'WITH "_node_b" AS (WITH "_node_x" AS (SELECT * FROM "t") SELECT * FROM "_node_x"), "_node_c" AS (WITH "_node_x" AS (SELECT * FROM "t") SELECT * FROM "_node_x" WHERE "quantity" > 0) SELECT "_node_b"."quantity", "_node_c"."revenue" AS "v_right" FROM "_node_b" LEFT JOIN "_node_c" ON "_node_b"."quantity" = "_node_c"."quantity"',
      ],
      [
        'F step',
        'WITH "_node_j" AS (SELECT * FROM "_node_j_js") SELECT * FROM "_node_j"',
      ],
      ['F table', 'SELECT * FROM "_node_j_js"'],
      [
        'G values',
        'SELECT CAST("region" AS VARCHAR) AS v, COUNT(*) AS n FROM (WITH "_node_1" AS (SELECT * FROM "t") SELECT * FROM "_node_1") AS _s WHERE "region" IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT 501',
      ],
      [
        'G range',
        'SELECT MIN("price") AS lo, MAX("price") AS hi, COUNT(DISTINCT "price") AS d FROM (WITH "_node_1" AS (SELECT * FROM "t") SELECT * FROM "_node_1") AS _s',
      ],
      [
        'H nulls',
        '\n  SELECT COUNT(*) - COUNT("price") as null_count, COUNT(DISTINCT "price") as distinct_count FROM "t"  ',
      ],
      [
        'H nested',
        'SELECT n FROM (SELECT (SELECT MIN("price") FROM "t") AS lo, COUNT(*) AS n FROM "t") ORDER BY 1',
      ],
      [
        'I join',
        'WITH "_node_1" AS (SELECT * FROM "ventas"), "_node_2" AS (SELECT * FROM "t") SELECT * FROM "_node_1" a JOIN "_node_2" b ON a.quantity = b.quantity',
      ],
      [
        'I mixed',
        'SELECT a.quantity, (SELECT MAX(price) FROM t) m, ROW_NUMBER() OVER (PARTITION BY a.region ORDER BY a.price) rn FROM ventas a, t WHERE a.quantity IN (SELECT quantity FROM t) UNION ALL SELECT 1, 2, 3',
      ],
      ['J spaces', 'SELECT * FROM "Nombre del juego"'],
      ['J quote', 'SELECT * FROM "a""b"'],
      ['J upper', 'SELECT * FROM "VENTAS"'],
      ['J mixed', 'select * from Ventas'],
      [
        'K CTE wins over an owned table',
        'WITH "_node_j_js" AS (SELECT 1 AS z) SELECT * FROM "_node_j_js"',
      ],
      ['trailing NBSP', `SELECT * FROM ventas${NBSP}`],
      ['NBSP in a string', `SELECT 'a${NBSP}' AS v FROM ventas`],
      [
        'z05',
        'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT n FROM r LIMIT 10',
      ],
      ['unnest', 'SELECT unnest([1, 2, 3]) AS x'],
      [
        'i13',
        'SELECT version() AS v, current_database() AS db, current_schema() AS s',
      ],
    ];

    it.each(shapes)('%s', async (id, sql) => {
      await expect(
        m.service.assertQueryAccess(sql, 'beto'),
      ).resolves.toBeUndefined();
      const result = await m.service.executeQueryLimited(sql, 250);
      // The decoy row has product 'P' and region 'Norte', so the filters of B and D match nothing.
      if (id === 'B' || id === 'D') expect(result.rows).toEqual([]);
      else expect(result.rows.length).toBeGreaterThan(0);
    });
  });
});
