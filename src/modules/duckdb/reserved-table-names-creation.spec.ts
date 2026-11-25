import { BadRequestException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';

describe('tables are never created with a reserved name', () => {
  let m: MemoryService;
  beforeEach(async () => {
    m = await createMemoryService({ lockDown: true });
    fs.mkdirSync(path.join(m.dir, 'data'));
  });
  afterEach(() => m.close());

  it('assertCanReplace refuses reserved names with 400 and the exact text', async () => {
    for (const name of ['sqlite_master', 'PG_CLASS', `${m.uploads}/*.csv`]) {
      const result = m.service.assertCanReplace(name, 'beto');
      await expect(result).rejects.toBeInstanceOf(BadRequestException);
      await expect(result).rejects.toMatchObject({
        message: `El nombre de tabla «${name}» no está permitido. Usa otro nombre.`,
      });
    }
  });

  it('assertCanReplace accepts ordinary names, including information_schema view names', async () => {
    await expect(
      m.service.assertCanReplace('nueva', 'beto'),
    ).resolves.toBeUndefined();
    await expect(
      m.service.assertCanReplace('tables', 'beto'),
    ).resolves.toBeUndefined();
  });

  it('resolveTableName adds a suffix to reserved names', async () => {
    expect(await m.service.resolveTableName('sqlite_master')).toBe(
      'sqlite_master_1',
    );
    await m.run('CREATE TABLE sqlite_master_1 AS SELECT 1 AS x');
    expect(await m.service.resolveTableName('sqlite_master')).toBe(
      'sqlite_master_2',
    );
    expect(await m.service.resolveTableName('ventas')).toBe('ventas');
  });

  it('an upload named like a catalog view does not break getTables()', async () => {
    // The sandbox allows uploads/ under process.cwd(), which is the real path of the temporary folder.
    const file = path.join(process.cwd(), 'uploads', 'duckdb_tables.csv');
    fs.writeFileSync(file, 'x\n1\n');
    const name = await m.service.resolveTableName('duckdb_tables');
    expect(name).toBe('duckdb_tables_1');
    await m.service.loadFileFromDisk(file, name, 'csv', { owners: ['beto'] });
    await expect(m.service.getTables()).resolves.toContain('duckdb_tables_1');
  });
});
