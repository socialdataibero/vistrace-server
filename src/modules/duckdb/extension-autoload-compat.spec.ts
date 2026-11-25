import * as fs from 'fs';
import * as path from 'path';
import { createMemoryService } from '../../../test/duckdb-memory-service';
import { ColumnInfo, DuckdbService } from './duckdb.service';

type Outcome = { ok: true; value: unknown } | { ok: false; error: string };

const plain = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (_key, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    ),
  ) as unknown;

const QUERIES: Record<string, string> = {
  json_extract: `SELECT json_extract('{"a": {"b": [1, 2, 3]}}', '$.a.b[1]') AS v, json_extract_string('{"c": "hola"}', '$.c') AS s`,
  strftime: `SELECT strftime(TIMESTAMP '2024-03-05 14:07:09', '%Y/%m/%d %H:%M') AS v`,
  date_trunc: `SELECT date_trunc('month', DATE '2024-03-17') AS d, date_trunc('hour', TIMESTAMP '2024-03-17 10:45:00') AS t`,
  time_zone: `SELECT (TIMESTAMPTZ '2024-07-01 12:00:00+00' AT TIME ZONE 'America/Mexico_City')::VARCHAR AS v`,
  collation: `SELECT x FROM (VALUES ('b'), ('A'), ('a'), ('B')) AS t(x) ORDER BY x COLLATE NOCASE, x`,
  regexp_matches: `SELECT x, regexp_matches(x, '^ve[nm]') AS m FROM (VALUES ('ventas'), ('metas')) AS t(x) ORDER BY x`,
  list_functions: `SELECT list_transform([1, 2, 3], x -> x * 2) AS doble, list_filter([1, 2, 3, 4], x -> x % 2 = 0) AS pares, list_sum([1, 2, 3]) AS suma, list_sort([3, 1, 2]) AS orden`,
  string_agg: `SELECT string_agg(x, ', ' ORDER BY x) AS v FROM (VALUES ('c'), ('a'), ('b')) AS t(x)`,
};

const COLUMNS: ColumnInfo[] = [
  { name: 'id', type: 'INTEGER', nullable: true },
  { name: 'nombre', type: 'VARCHAR', nullable: true },
  { name: 'monto', type: 'DOUBLE', nullable: true },
  { name: 'fecha', type: 'DATE', nullable: true },
];

/**
 * Runs the same operations on a fresh in-memory service. `lock` applies the sandbox after the parquet file has been
 * written. Each service lives alone, because the helper moves process.cwd().
 */
async function runOperations(
  lock: (
    service: DuckdbService,
    run: (sql: string) => Promise<void>,
  ) => Promise<void>,
): Promise<Record<string, Outcome>> {
  const m = await createMemoryService({ lockDown: false });
  const outcomes: Record<string, Outcome> = {};
  const attempt = async (name: string, op: () => Promise<unknown>) => {
    try {
      outcomes[name] = { ok: true, value: plain(await op()) };
    } catch (err) {
      outcomes[name] = { ok: false, error: (err as Error).message };
    }
  };
  try {
    // The sandbox allows uploads/ under process.cwd(), which is the real path of the temporary folder.
    const uploads = path.join(process.cwd(), 'uploads');
    fs.mkdirSync(path.join(process.cwd(), 'data'), { recursive: true });
    const file = (name: string) => path.join(uploads, name);
    fs.writeFileSync(
      file('ventas.csv'),
      'id,nombre,monto\n1,Ana,10.5\n2,Beto,7\n',
    );
    fs.writeFileSync(
      file('ventas.tsv'),
      'id\tnombre\tmonto\n1\tAna\t10.5\n2\tBeto\t7\n',
    );
    fs.writeFileSync(
      file('ventas.json'),
      '[{"id": 1, "nombre": "Ana", "monto": 10.5}, {"id": 2, "nombre": "Beto", "monto": 7}]',
    );
    await m.run(
      `COPY (SELECT 1 AS id, 'Ana' AS nombre, 10.5 AS monto UNION ALL SELECT 2, 'Beto', 7) TO '${file('ventas.parquet')}' (FORMAT PARQUET)`,
    );
    await lock(m.service, (sql) => m.run(sql));
    const s = m.service;
    const table = (name: string) =>
      m.all(`SELECT * FROM "${name}" ORDER BY ALL`);

    await attempt('importTableData', async () => {
      await s.importTableData(
        't_filas',
        [
          { id: 1, nombre: 'Ana', monto: 10.5, fecha: '2024-03-05' },
          { id: 2, nombre: 'Beto', monto: 7, fecha: '2024-04-01' },
        ],
        COLUMNS,
      );
      return table('t_filas');
    });
    for (const ext of ['csv', 'tsv', 'json', 'parquet']) {
      await attempt(`loadFileFromDisk ${ext}`, async () => {
        await s.loadFileFromDisk(file(`ventas.${ext}`), `t_${ext}`, ext, {
          owners: ['beto'],
        });
        return table(`t_${ext}`);
      });
    }
    await attempt('exportQueryToParquet', async () => {
      const buffer = await s.exportQueryToParquet(
        "SELECT 1 AS id, 'Ana' AS nombre UNION ALL SELECT 2, 'Beto'",
      );
      fs.writeFileSync(file('exportado.parquet'), buffer);
      return m.all(
        `SELECT * FROM read_parquet('${file('exportado.parquet')}') ORDER BY ALL`,
      );
    });
    for (const [name, sql] of Object.entries(QUERIES)) {
      await attempt(name, () => s.executeQuery(sql));
    }
  } finally {
    await m.close();
  }
  return outcomes;
}

describe('turning off extension auto-install and auto-load', () => {
  it('changes nothing for the operations the server and analysts use today', async () => {
    const before = await runOperations(async (_service, run) => {
      const uploads = path
        .join(process.cwd(), 'uploads')
        .replace(/\\/g, '/')
        .replace(/'/g, "''");
      await run(`SET allowed_directories = ['${uploads}']`);
      await run(`SET enable_external_access = false`);
      await run(`SET lock_configuration = true`);
    });
    const after = await runOperations((service) =>
      (
        service as unknown as { lockDownDatabase(): Promise<void> }
      ).lockDownDatabase(),
    );

    const shape = (o: Record<string, Outcome>) =>
      Object.fromEntries(
        Object.entries(o).map(([k, v]) => [k, v.ok ? v.value : 'error']),
      );
    expect(Object.keys(after)).toEqual(Object.keys(before));
    expect(shape(after)).toEqual(shape(before));
    // Every operation works today; a failure here means the comparison above proves nothing.
    expect(
      Object.entries(before)
        .filter(([, v]) => !v.ok)
        .map(([k, v]) => `${k}: ${(v as { error: string }).error}`),
    ).toEqual([]);
  });
});
