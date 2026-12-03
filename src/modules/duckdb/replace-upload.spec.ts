import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DuckdbService } from './duckdb.service';

// F-029: uploading a file again can replace the user's own table instead of adding a _2 copy.
describe('DuckdbService replaceTableFromDisk', () => {
  const cwd = process.cwd();
  let service: DuckdbService;
  let dir: string;

  const csv = (name: string, body: string) => {
    const file = path.join(dir, 'uploads', name);
    fs.writeFileSync(file, body);
    return file;
  };
  const meta = (storedFile: string, owner: string) => ({ createdAt: Date.now(), storedFile, owners: [owner] });

  beforeAll(async () => {
    // realpath: on macOS tmpdir is /var/... but cwd (and the DuckDB sandbox) resolve to /private/var/...
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vt-replace-')));
    process.chdir(dir);
    fs.mkdirSync('uploads');
    service = new DuckdbService();
    await service.onModuleInit();
  });

  afterAll(() => {
    service.onModuleDestroy();
    process.chdir(cwd);
  });

  it('keeps the table name, loads the new rows and removes the old file', async () => {
    const first = csv('a.csv', 'x\n1\n2\n');
    await service.loadFileFromDisk(first, 'sales', 'csv', meta('a.csv', 'ana'));
    const second = csv('b.csv', 'x\n1\n2\n3\n');

    const loaded = await service.replaceTableFromDisk(second, 'sales', 'csv', meta('b.csv', 'ana'), 'ana');

    expect(loaded.rowCount).toBe(3);
    expect(await service.getTables()).toEqual(['sales']);
    expect(fs.existsSync(first)).toBe(false);
  });

  it("refuses to replace another user's table", async () => {
    const file = csv('c.csv', 'x\n9\n');
    await expect(service.replaceTableFromDisk(file, 'sales', 'csv', meta('c.csv', 'bob'), 'bob')).rejects.toThrow('Tabla no encontrada');
    expect((await service.executeQueryLimited('SELECT COUNT(*) AS n FROM sales')).rows[0].n).toBe(3);
  });
});
