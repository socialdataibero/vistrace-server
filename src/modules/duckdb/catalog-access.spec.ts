import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DuckdbService } from './duckdb.service';

// F-001: DuckDB catalog views list every user's tables, so user SQL must not read them.
describe('DuckdbService catalog access', () => {
  const cwd = process.cwd();
  let service: DuckdbService;

  beforeAll(async () => {
    process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'vt-duckdb-')));
    service = new DuckdbService();
    await service.onModuleInit();
  });

  afterAll(() => {
    service.onModuleDestroy();
    process.chdir(cwd);
  });

  it.each(['SELECT * FROM pg_class', 'SELECT * FROM sqlite_master', 'SELECT * FROM duckdb_columns'])(
    'rejects %s',
    async (sql) => {
      await expect(service.assertQueryAccess(sql, 'laba')).rejects.toThrow('Consulta no permitida');
    },
  );
});
