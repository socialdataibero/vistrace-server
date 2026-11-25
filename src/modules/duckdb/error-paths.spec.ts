import { BadRequestException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';
import { DuckdbService } from './duckdb.service';

describe('DuckDB error messages do not reveal server folders', () => {
  let m: MemoryService;
  let uploads: string;
  beforeEach(async () => {
    m = await createMemoryService({ lockDown: true });
    // The same folder the controllers and the service write to.
    uploads = path.join(process.cwd(), 'uploads');
  });
  afterEach(() => m.close());

  const failure = async (work: Promise<unknown>) => {
    const error: unknown = await work.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).message;
  };

  const expectNoServerFolder = (message: string) => {
    for (const folder of [
      process.cwd(),
      m.dir,
      fs.realpathSync(m.dir),
      path.basename(m.dir),
      os.homedir(),
    ]) {
      expect(message).not.toContain(folder);
    }
  };

  it('a malformed .json upload', async () => {
    const file = path.join(uploads, '1732300000002-abc-malo.json');
    fs.writeFileSync(file, '{"a": 1,,,');
    const message = await failure(
      m.service.loadFileFromDisk(file, 'malo', 'json', { owners: ['beto'] }),
    );
    expectNoServerFolder(message);
    expect(message).toContain('Malformed JSON in file "./uploads/');
  });

  it('a malformed .json upload under a long folder path', async () => {
    // DuckDB's "LINE 1:" excerpt cuts this path short; no piece of the folder may remain.
    const deep = path.join(
      uploads,
      'Proyectos_IA',
      'data_visualization',
      'App_VisTrace',
      'vistrace-server',
    );
    fs.mkdirSync(path.join(deep, 'uploads'), { recursive: true });
    process.chdir(deep);
    try {
      const file = path.join(
        process.cwd(),
        'uploads',
        '1732300000005-1a2b3c4d-encuesta_hogares_2024.json',
      );
      fs.writeFileSync(file, '{"a": 1,,,');
      const message = await failure(
        m.service.loadFileFromDisk(file, 'encuesta_hogares_2024', 'json', {
          owners: ['beto'],
        }),
      );
      expectNoServerFolder(message);
      expect(message).toContain('Malformed JSON in file "./uploads/');
      expect(message).toMatch(/LINE 1: .*read_json\('\.\/\.\.\./);
      expect(message).not.toContain('Proyectos_IA');
    } finally {
      process.chdir(m.dir);
    }
  });

  it('a broken .csv upload', async () => {
    const file = path.join(uploads, '1732300000003-abc-malo.csv');
    fs.writeFileSync(file, Buffer.from([0x61, 0x2c, 0x62, 0x0a, 0xff, 0xfe]));
    const message = await failure(
      m.service.loadFileFromDisk(file, 'malo', 'csv', { owners: ['beto'] }),
    );
    expectNoServerFolder(message);
    expect(message).toContain('Invalid unicode');
    expect(message).toContain('file = ./uploads/1732300000003-abc-malo.csv');
  });

  it('a missing file', async () => {
    const file = path.join(uploads, '1732300000004-abc-no-existe.csv');
    const message = await failure(
      m.service.loadFileFromDisk(file, 'falta', 'csv', { owners: ['beto'] }),
    );
    expectNoServerFolder(message);
    expect(message).toContain('No files found that match the pattern');
  });

  it('a failing COPY while publishing', async () => {
    fs.rmSync(uploads, { recursive: true, force: true });
    const message = await failure(
      m.service.exportQueryToParquet('SELECT 1 AS a'),
    );
    expectNoServerFolder(message);
    expect(message).toContain('./uploads/__publish_');
  });

  it('a failing query that names a file in the uploads folder', async () => {
    const message = await failure(
      m.service.executeQuery(
        `SELECT * FROM read_csv('${uploads}/no-existe.csv')`,
      ),
    );
    expectNoServerFolder(message);
    expect(message).toContain('No files found that match the pattern');
  });

  it('a working folder with an apostrophe, which the SQL text doubles', async () => {
    // Short enough that the "LINE 1:" excerpt repeats the whole path as written in the SQL, with '' for '.
    const folder = "/srv/d'souza/vistrace-server";
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(folder);
    try {
      const file = `${folder}/uploads/1-f.json`.replace(/'/g, "''");
      const message = await failure(
        m.service.executeQuery(`SELECT * FROM read_json('${file}')`),
      );
      expect(message).not.toContain('souza');
      expect(message).toContain('"./uploads/1-f.json"');
      expect(message).toMatch(
        /LINE 1: .*read_json\('\.\/uploads\/1-f\.json'\)/,
      );
    } finally {
      cwd.mockRestore();
    }
  });

  it('a huge error text is cut short', async () => {
    // The client sets the size of DuckDB's text with a 60-byte query; the folder loops must not run over all of it.
    const message = await failure(
      m.service.executeQuery(
        "SELECT CAST(repeat('/', 5000000) AS INTEGER) AS x",
      ),
    );
    expect(message).toContain('Could not convert string');
    expect(message.length).toBeLessThanOrEqual(4003);
  });

  it('a folder that the cut leaves unfinished is still removed', () => {
    const scrub = (
      DuckdbService as unknown as {
        withoutServerFolders: (message: string) => string;
      }
    ).withoutServerFolders;
    const folder = process.cwd();
    for (const before of [3990, 4000 - folder.length + 3]) {
      const message = scrub(
        `${'x'.repeat(before)}${folder}/uploads/1-abc-f.csv`,
      );
      expect(message).not.toContain(folder.slice(0, 4));
    }
  });

  it('a table dropped mid-request does not suggest another account table', async () => {
    await m.run('CREATE TABLE ventas AS SELECT 1 AS a');
    m.setOwners('ventas', ['ana']);
    await m.run('CREATE TABLE ventaz_nomina_rh AS SELECT 1 AS a');
    m.setOwners('ventaz_nomina_rh', ['beto']);
    // GET /tables/:name/export: the owner check passes, then another tab of ana drops the table.
    await m.service.assertOwnsTable('ventas', 'ana');
    const exported = failure(m.service.exportTableData('ventas'));
    await m.run('DROP TABLE ventas');
    // POST /query/execute: the access check passes, then the table is dropped.
    await m.run('CREATE TABLE ventas AS SELECT 1 AS a');
    await m.service.assertQueryAccess('SELECT * FROM ventas', 'ana');
    await m.run('DROP TABLE ventas');
    const queried = failure(m.service.executeQuery('SELECT * FROM ventas'));
    for (const message of [await exported, await queried]) {
      expect(message).toContain('Table with name ventas does not exist!');
      expect(message).not.toContain('ventaz');
    }
  });

  it('a failing query that names a file in the home folder', async () => {
    // Refused by the DuckDB sandbox before any file is touched.
    const file = path.join(os.homedir(), 'vistrace-no-existe-7f3a.csv');
    const message = await failure(
      m.service.executeQuery(`SELECT * FROM read_csv('${file}')`),
    );
    expectNoServerFolder(message);
    expect(message).toContain('Permission Error');
    expect(message).toContain('~/vistrace-no-existe-7f3a.csv');
  });
});
