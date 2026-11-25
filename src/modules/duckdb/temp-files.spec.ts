import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';
import { ColumnInfo } from './duckdb.service';

describe('temporary upload files', () => {
  let m: MemoryService;
  beforeEach(async () => (m = await createMemoryService({ lockDown: true })));
  afterEach(async () => {
    jest.restoreAllMocks();
    await m.close();
  });

  it('two imports in the same millisecond keep their own rows', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1732300000500);
    const cols: ColumnInfo[] = [{ name: 'v', type: 'VARCHAR', nullable: true }];
    await Promise.all([
      m.service.importTableData('t_ana', [{ v: 'ANA' }], cols),
      m.service.importTableData('t_beto', [{ v: 'BETO' }], cols),
    ]);
    now.mockRestore();
    expect(await m.all('SELECT v FROM t_ana')).toEqual([{ v: 'ANA' }]);
    expect(await m.all('SELECT v FROM t_beto')).toEqual([{ v: 'BETO' }]);
  });
});
