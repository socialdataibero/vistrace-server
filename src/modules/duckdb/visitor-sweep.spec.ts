import * as fs from 'fs';
import * as path from 'path';
import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';
import { TableMeta } from './duckdb.service';

const VISITOR = 'v1@public.ibero-data';

describe('dropExpiredVisitorTables', () => {
  let m: MemoryService;
  let tableMeta: Map<string, TableMeta>;
  beforeEach(async () => {
    m = await createMemoryService({ lockDown: true });
    fs.mkdirSync(path.join(m.dir, 'data'));
    tableMeta = (m.service as unknown as { tableMeta: Map<string, TableMeta> })
      .tableMeta;
  });
  afterEach(() => m.close());

  it('removes a stale entry without dropping a table spelled differently', async () => {
    await m.run('CREATE TABLE "Ventas" AS SELECT 1 AS x');
    m.setOwners('Ventas', ['beto']);
    tableMeta.set('ventas', { owners: [VISITOR], createdAt: 0 });

    expect(await m.service.dropExpiredVisitorTables(Date.now())).toEqual([
      'ventas',
    ]);
    expect(await m.service.getTables()).toContain('Ventas');
    expect(tableMeta.has('ventas')).toBe(false);
  });

  it('drops a real expired visitor table', async () => {
    await m.run('CREATE TABLE vis AS SELECT 1 AS x');
    tableMeta.set('vis', { owners: [VISITOR], createdAt: 0 });

    expect(await m.service.dropExpiredVisitorTables(Date.now())).toEqual([
      'vis',
    ]);
    expect(await m.service.getTables()).not.toContain('vis');
  });

  it('still repairs a broken catalog when getTables() fails', async () => {
    await m.run('CREATE TABLE "duckdb_tables" AS SELECT 1 AS x');
    tableMeta.set('duckdb_tables', { owners: [VISITOR] });

    expect(await m.service.dropExpiredVisitorTables(Date.now())).toEqual([
      'duckdb_tables',
    ]);
    await expect(m.service.getTables()).resolves.toBeDefined();
  });
});

describe('dropTable through a stale entry (DELETE /files/:filename)', () => {
  let m: MemoryService;
  let tableMeta: Map<string, TableMeta>;
  beforeEach(async () => {
    m = await createMemoryService({ lockDown: true });
    fs.mkdirSync(path.join(m.dir, 'data'));
    tableMeta = (m.service as unknown as { tableMeta: Map<string, TableMeta> })
      .tableMeta;
  });
  afterEach(() => m.close());

  const deleteFile = async (filename: string, username: string) => {
    for (const t of m.service.tablesForStoredFile(filename, username)) {
      await m.service.dropTable(t, username);
    }
  };

  it("does not drop another account's table spelled differently", async () => {
    await m.run('CREATE TABLE "Ventas" AS SELECT 1 AS x');
    m.setOwners('Ventas', ['ana']);
    tableMeta.set('ventas', { owners: ['beto'], storedFile: 'f-ventas.csv' });

    await deleteFile('f-ventas.csv', 'beto');

    expect(await m.service.getTables()).toContain('Ventas');
    expect(tableMeta.has('ventas')).toBe(false);
    expect(tableMeta.get('Ventas')?.owners).toEqual(['ana']);
  });

  it('drops the account own table', async () => {
    await m.run('CREATE TABLE mia AS SELECT 1 AS x');
    tableMeta.set('mia', { owners: ['beto'], storedFile: 'f-mia.csv' });

    await deleteFile('f-mia.csv', 'beto');

    expect(await m.service.getTables()).not.toContain('mia');
    expect(tableMeta.has('mia')).toBe(false);
  });

  it('still drops an own table that breaks the catalog', async () => {
    await m.run('CREATE TABLE "duckdb_tables" AS SELECT 1 AS x');
    tableMeta.set('duckdb_tables', { owners: ['beto'] });

    await m.service.dropTable('duckdb_tables', 'beto');

    await expect(m.service.getTables()).resolves.not.toContain('duckdb_tables');
  });
});
