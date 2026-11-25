import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';

describe('importTableData with no rows: column types', () => {
  let m: MemoryService;
  beforeEach(async () => (m = await createMemoryService({ lockDown: true })));
  afterEach(() => m.close());

  const columnType = async (table: string, column: string) => {
    const rows = await m.all(`DESCRIBE "${table}"`);
    return rows.find((r) => r['column_name'] === column)?.['column_type'];
  };

  it('does not run SQL injected through a NUMERIC type', async () => {
    await m.run(
      "CREATE TABLE notas_eva AS SELECT 'Eva' AS nombre, 9.5 AS nota",
    );
    await m.service.importTableData(
      'mia',
      [],
      [
        {
          name: 'a',
          type: 'NUMERIC); DROP TABLE notas_eva; SELECT (1',
          nullable: true,
        },
      ],
    );
    expect(await m.service.getTables()).toContain('notas_eva');
    expect(await columnType('mia', 'a')).toBe('DOUBLE');
  });

  it('does not run SQL injected through a DECIMAL type', async () => {
    await m.service.importTableData(
      'mia',
      [],
      [
        {
          name: 'a',
          type: 'DECIMAL(10,2)); CREATE TABLE inyectada AS SELECT 1 AS z; SELECT (1',
          nullable: true,
        },
      ],
    );
    // The old code upper-cased the injected text, so the table would be named INYECTADA.
    const tables = (await m.service.getTables()).map((t) => t.toLowerCase());
    expect(tables).not.toContain('inyectada');
  });

  it('keeps well-formed DECIMAL and NUMERIC types', async () => {
    await m.service.importTableData(
      'mia',
      [],
      [
        { name: 'a', type: 'decimal(18, 3)', nullable: true },
        { name: 'b', type: 'NUMERIC', nullable: true },
        { name: 'c', type: 'DECIMAL(10,2)', nullable: true },
      ],
    );
    expect(await columnType('mia', 'a')).toBe('DECIMAL(18,3)');
    expect(await columnType('mia', 'b')).toBe('DECIMAL(18,3)');
    expect(await columnType('mia', 'c')).toBe('DECIMAL(10,2)');
  });

  it('keeps DECIMAL list and array types as DESCRIBE writes them', async () => {
    await m.service.importTableData(
      'mia',
      [],
      [
        { name: 'a', type: 'DECIMAL(10,2)[]', nullable: true },
        { name: 'b', type: 'DECIMAL(4,1)[2]', nullable: true },
      ],
    );
    expect(await columnType('mia', 'a')).toBe('DECIMAL(10,2)[]');
    expect(await columnType('mia', 'b')).toBe('DECIMAL(4,1)[2]');
  });

  it('does not run SQL injected after a list suffix', async () => {
    await m.service.importTableData(
      'mia',
      [],
      [
        {
          name: 'a',
          type: 'DECIMAL(10,2)[]); CREATE TABLE inyectada AS SELECT 1 AS z; SELECT ([1',
          nullable: true,
        },
      ],
    );
    const tables = (await m.service.getTables()).map((t) => t.toLowerCase());
    expect(tables).not.toContain('inyectada');
    expect(await columnType('mia', 'a')).toBe('DOUBLE');
  });

  it('handles a long malformed type in linear time', async () => {
    // A regex that backtracks between two runs of spaces takes seconds here and blocks the whole server.
    const type = 'DECIMAL' + ' '.repeat(199_992) + '[';
    expect(type).toHaveLength(200_000);
    const start = Date.now();
    await m.service.importTableData(
      'mia',
      [],
      [{ name: 'a', type, nullable: true }],
    );
    expect(Date.now() - start).toBeLessThan(500);
    expect(await columnType('mia', 'a')).toBe('DOUBLE');
  });
});
