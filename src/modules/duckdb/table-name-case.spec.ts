import { ConflictException } from '@nestjs/common';
import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';

describe('table names compared the way DuckDB compares them', () => {
  let m: MemoryService;
  beforeEach(async () => {
    m = await createMemoryService({ lockDown: true });
    await m.run(
      "CREATE TABLE ventas AS SELECT * FROM (VALUES (1, 'Norte'), (2, 'Sur')) AS t(id, region)",
    );
    m.setOwners('ventas', ['ana']);
  });
  afterEach(() => m.close());

  const rowsOfVentas = () => m.all('SELECT * FROM ventas ORDER BY id');

  it('assertCanReplace refuses another spelling of an existing table', async () => {
    await expect(
      m.service.assertCanReplace('Ventas', 'beto'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      m.service.assertCanReplace('ventas', 'beto'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      m.service.assertCanReplace('ventas', 'ana'),
    ).resolves.toBeUndefined();
    await expect(
      m.service.assertCanReplace('VENTAS', 'ana'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      m.service.assertCanReplace('nueva', 'beto'),
    ).resolves.toBeUndefined();
    expect(await rowsOfVentas()).toEqual([
      { id: 1, region: 'Norte' },
      { id: 2, region: 'Sur' },
    ]);
  });

  it('resolveTableName treats ASCII case variants as taken', async () => {
    expect(await m.service.resolveTableName('VENTAS')).toBe('VENTAS_1');
    expect(await m.service.resolveTableName('nueva')).toBe('nueva');
    expect(await rowsOfVentas()).toHaveLength(2);
  });

  it('resolveTableName keeps non-ASCII case variants distinct', async () => {
    await m.run('CREATE TABLE "año" AS SELECT 1 AS x');
    expect(await m.service.resolveTableName('AÑO')).toBe('AÑO');
  });
});
