import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';

interface Internals {
  runAsync(sql: string): Promise<void>;
  lockDownDatabase(): Promise<void>;
}

describe('lockDownDatabase', () => {
  let m: MemoryService;
  let internals: Internals;
  beforeEach(async () => {
    m = await createMemoryService({ lockDown: false });
    internals = m.service as unknown as Internals;
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await m.close();
  });

  // Runs the real runAsync for every statement except the one that `match` picks.
  const stubRunAsync = (
    match: (sql: string) => boolean,
    replacement: () => Promise<void>,
  ) => {
    const original = internals.runAsync.bind(m.service) as (
      sql: string,
    ) => Promise<void>;
    jest
      .spyOn(internals, 'runAsync')
      .mockImplementation((sql: string) =>
        match(sql) ? replacement() : original(sql),
      );
  };

  it('applies the sandbox', async () => {
    await expect(internals.lockDownDatabase()).resolves.toBeUndefined();
    const rows = await m.all(
      "SELECT current_setting('lock_configuration') AS v",
    );
    expect(rows[0]['v']).toBe(true);
    await expect(
      m.all("SELECT * FROM read_text('/etc/hosts')"),
    ).rejects.toThrow();
  });

  it('rejects when a SET fails', async () => {
    stubRunAsync(
      (sql) => sql.startsWith('SET enable_external_access'),
      () => Promise.reject(new Error('Connection Error: simulated')),
    );
    await expect(internals.lockDownDatabase()).rejects.toThrow(
      'Connection Error: simulated',
    );
  });

  it('rejects when the settings did not take effect', async () => {
    stubRunAsync(
      (sql) => sql === 'SET lock_configuration = true',
      () => Promise.resolve(),
    );
    await expect(internals.lockDownDatabase()).rejects.toThrow(
      'DuckDB sandbox settings did not take effect',
    );
  });
});
