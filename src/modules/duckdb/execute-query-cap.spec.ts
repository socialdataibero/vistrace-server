import { BadRequestException } from '@nestjs/common';
import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';

describe('executeQuery row cap', () => {
  let m: MemoryService;
  beforeEach(async () => (m = await createMemoryService({ lockDown: true })));
  afterEach(() => m.close());

  it('returns up to 10000 rows', async () => {
    const result = await m.service.executeQuery(
      'SELECT * FROM range(0, 10000) r(k)',
    );
    expect(result.rows).toHaveLength(10000);
    expect(result.totalRows).toBe(10000);
  });

  it('refuses more than 10000 rows', async () => {
    const promise = m.service.executeQuery(
      'SELECT * FROM range(0, 10001) r(k)',
    );
    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toMatchObject({
      message:
        'La consulta devuelve más de 10000 filas. Agrega un LIMIT o agrupa los datos.',
    });
  });

  it.each([
    'SELECT 1 AS x;',
    'SELECT 1 AS x -- nota',
    'SELECT 1 AS x -- nota;',
  ])('accepts %j', async (sql) => {
    const result = await m.service.executeQuery(sql);
    expect(result.rows).toHaveLength(1);
  });

  it('keeps the order of the rows', async () => {
    const result = await m.service.executeQuery(
      'SELECT k FROM range(0, 5) r(k) ORDER BY k DESC',
    );
    expect(result.rows.map((r) => r['k'])).toEqual([4, 3, 2, 1, 0]);
  });

  it('renames repeated column names, as the preview endpoint does', async () => {
    const result = await m.service.executeQuery('SELECT 1 AS a, 2 AS a');
    expect(result.rows).toHaveLength(1);
    expect(Object.keys(result.rows[0])).toEqual(['a', 'a_1']);
  });
});
