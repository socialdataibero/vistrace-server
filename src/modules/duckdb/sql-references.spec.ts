import * as duckdb from 'duckdb';
import { collectSqlReferences, queryAccessError } from './sql-references';

describe('collectSqlReferences', () => {
  const db = new duckdb.Database(':memory:');
  const conn = db.connect();

  afterAll(() => db.close());

  function serialize(sql: string): Promise<string> {
    return new Promise((resolve, reject) => {
      conn.all(`SELECT json_serialize_sql('${sql.replace(/'/g, "''")}') AS j`, (err, rows) => {
        if (err) reject(err);
        else resolve(String(rows[0]['j']));
      });
    });
  }

  async function refs(sql: string) {
    return collectSqlReferences(await serialize(sql));
  }

  it('lists tables from joins, subqueries and CTE bodies, without the CTE names', async () => {
    const r = await refs('WITH x AS (SELECT * FROM a) SELECT * FROM x JOIN b USING (id) WHERE id IN (SELECT id FROM c)');
    expect(r.tables.sort()).toEqual(['a', 'b', 'c']);
    expect(r.forbidden).toEqual([]);
  });

  it('keeps the spelling of quoted table names', async () => {
    expect((await refs('SELECT * FROM "Censo_Parquet"')).tables).toEqual(['Censo_Parquet']);
  });

  it('forbids table functions that read files or the catalog', async () => {
    expect((await refs("SELECT * FROM read_parquet('uploads/x.parquet')")).forbidden).toEqual(['read_parquet']);
    expect((await refs('SELECT * FROM duckdb_tables()')).forbidden).toEqual(['duckdb_tables']);
    expect((await refs("SELECT * FROM a JOIN read_csv('f.csv') USING (id)")).forbidden).toEqual(['read_csv']);
  });

  it('forbids other schemas and catalogs', async () => {
    expect((await refs('SELECT * FROM information_schema.tables')).forbidden).toEqual(['information_schema.tables']);
  });

  it('forbids SHOW and anything that is not a single SELECT', async () => {
    expect((await refs('SHOW TABLES')).forbidden.length).toBeGreaterThan(0);
    expect((await refs('DROP TABLE a')).forbidden.length).toBeGreaterThan(0);
    expect((await refs('SELECT 1; DROP TABLE a')).forbidden.length).toBeGreaterThan(0);
  });

  it('allows VALUES and constant selects', async () => {
    expect(await refs('SELECT 1 AS n')).toEqual({ tables: [], forbidden: [] });
    expect((await refs('SELECT * FROM (VALUES (1), (2)) t(n)')).forbidden).toEqual([]);
  });

  describe('scope', () => {
    // The service checks `sql + "\n"`, which is how DuckDB reads the SQL inside every wrapper that runs it.
    const checked = (sql: string) => refs(`${sql}\n`);
    const tablesOf = async (sql: string) => (await checked(sql)).tables;

    it('ignores a CTE used in the body', async () => {
      expect(await tablesOf('WITH t AS (SELECT 1) SELECT * FROM t')).toEqual([]);
    });

    it('reads the table from the definition of the CTE of the same name', async () => {
      expect(await tablesOf('WITH t AS (SELECT * FROM t) SELECT * FROM t')).toEqual(['t']);
    });

    it('does not let an earlier sibling see a later CTE', async () => {
      expect(await tablesOf('WITH a AS (SELECT * FROM t), t AS (SELECT 1) SELECT * FROM a')).toEqual(['t']);
    });

    it('lets a later sibling see an earlier CTE', async () => {
      expect(await tablesOf('WITH t AS (SELECT 1), a AS (SELECT * FROM t) SELECT * FROM a')).toEqual([]);
    });

    it('does not leak a CTE out of a subquery', async () => {
      expect(await tablesOf('SELECT * FROM (WITH t AS (SELECT 1) SELECT * FROM t), t')).toEqual(['t']);
    });

    it('does not leak a CTE out of a union arm', async () => {
      expect(await tablesOf('(WITH t AS (SELECT 1) SELECT * FROM t) UNION ALL SELECT * FROM t')).toEqual(['t']);
    });

    it('lets the recursive term of a recursive CTE see itself', async () => {
      expect(await tablesOf('WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM t WHERE n < 3) SELECT * FROM t')).toEqual([]);
    });

    it('reads the table from the anchor of a recursive CTE', async () => {
      expect(await tablesOf('WITH RECURSIVE t(v) AS (SELECT v FROM t UNION ALL SELECT v FROM t) SELECT * FROM t')).toEqual(['t']);
    });

    it('treats only the last arm of a chained union as the recursive term', async () => {
      expect(await tablesOf('WITH RECURSIVE t(v) AS (SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT v FROM t) SELECT * FROM t')).toEqual([]);
    });

    it('reads the table from RECURSIVE without a union', async () => {
      expect(await tablesOf('WITH RECURSIVE t AS (SELECT * FROM t) SELECT * FROM t')).toEqual(['t']);
    });

    it('reads the table from RECURSIVE with EXCEPT', async () => {
      expect(await tablesOf('WITH RECURSIVE t(v) AS (SELECT 1 EXCEPT SELECT v FROM t) SELECT * FROM t')).toEqual(['t']);
    });

    it('does not let a WITH around the whole recursive definition see the recursive CTE', async () => {
      expect(await tablesOf('WITH RECURSIVE t(v) AS (WITH s AS (SELECT * FROM t) SELECT 1 UNION ALL SELECT s.v FROM t, s) SELECT * FROM t')).toEqual(['t']);
    });

    it('lets a WITH inside the recursive term see the recursive CTE', async () => {
      expect(await tablesOf('WITH RECURSIVE r(v) AS (SELECT 1 UNION ALL (WITH t AS (SELECT * FROM r) SELECT v FROM t)) SELECT * FROM r')).toEqual([]);
    });

    it('reads the table from a MATERIALIZED definition of the same name', async () => {
      expect(await tablesOf('WITH t AS MATERIALIZED (SELECT * FROM t) SELECT * FROM t')).toEqual(['t']);
    });

    it('lets a later MATERIALIZED sibling see an earlier one', async () => {
      expect(await tablesOf('WITH a AS MATERIALIZED (SELECT 1), b AS MATERIALIZED (SELECT * FROM a) SELECT * FROM b')).toEqual([]);
    });

    it('never treats a qualified name as a CTE', async () => {
      expect(await tablesOf('WITH t AS (SELECT 1) SELECT * FROM main.t')).toEqual(['t']);
    });

    it('folds only ASCII letters', async () => {
      expect(await tablesOf('WITH "T" AS (SELECT 1) SELECT * FROM t')).toEqual([]);
      expect(await tablesOf('WITH "àna" AS (SELECT 1) SELECT * FROM "Àna"')).toEqual(['Àna']);
    });

    it('lists each folded name once, spelled as first written', async () => {
      expect(await tablesOf('SELECT * FROM "Ventas" JOIN ventas USING (k)')).toEqual(['Ventas']);
    });

    it('reads a trailing no-break space as the wrappers do', async () => {
      // Serialized without the trailing "\n", the result is [] (the CTE "ajena\u00a0" seems to be read): the review-1 F1 hole.
      expect(await tablesOf('WITH "ajena\u00a0" AS (SELECT 1 AS v) SELECT * FROM ajena\u00a0')).toEqual(['ajena']);
    });

    it('allows exactly one statement', async () => {
      expect((await checked('SELECT 1; SELECT 2')).forbidden).toContain('una sola sentencia SQL por consulta');
      expect((await checked("SELECT $$'$$ AS a; SELECT * FROM t --'")).forbidden).toContain('una sola sentencia SQL por consulta');
    });

    it('refuses DESCRIBE', async () => {
      expect((await checked('DESCRIBE t')).forbidden).toEqual(['DESCRIBE, SHOW o SUMMARIZE']);
    });

    it('lists a file path as a table name', async () => {
      expect(await tablesOf("SELECT * FROM '/x/y.csv'")).toEqual(['/x/y.csv']);
    });

    it('refuses unknown parse-tree shapes', () => {
      expect(collectSqlReferences('{"error":false,"statements":[{"node":{"type":"WEIRD_NODE","cte_map":{"map":[]}}}]}').forbidden).toEqual(['forma de consulta no reconocida (WEIRD_NODE)']);
      expect(collectSqlReferences('{"error":false,"statements":[{"node":{"type":"SELECT_NODE","cte_map":{"map":{}}}}]}').forbidden).toContain('forma de consulta no reconocida (cte_map)');
    });
  });

  describe('queryAccessError', () => {
    const notFound = (name: string) => `No se encontró la tabla «${name}» entre las de tu cuenta. Revisa el nombre o súbela desde «Datos».`;

    it('accepts an own table whatever the ASCII case', () => {
      expect(queryAccessError({ tables: ['Ventas'], forbidden: [] }, ['ventas'])).toBeNull();
    });

    it('does not fold non-ASCII letters', () => {
      expect(queryAccessError({ tables: ['AÑO'], forbidden: [] }, ['año'])).toBe(notFound('AÑO'));
    });

    it('never counts a reserved name as own', () => {
      expect(queryAccessError({ tables: ['sqlite_master'], forbidden: [] }, ['sqlite_master'])).toBe(notFound('sqlite_master'));
    });

    it('explains a missing previous step', () => {
      expect(queryAccessError({ tables: ['_node_5f0c8a2e-1b3d-4c5e-8f9a-0b1c2d3e4f50'], forbidden: [] }, [])).toBe('El paso anterior no tiene resultado: ejecútalo o corrígelo primero.');
    });

    it('treats an owned-table name that only starts with _node_ as a table', () => {
      expect(queryAccessError({ tables: ['_node_x_js'], forbidden: [] }, [])).toBe(notFound('_node_x_js'));
    });
  });
});
