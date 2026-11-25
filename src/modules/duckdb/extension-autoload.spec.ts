import * as os from 'os';
import {
  createMemoryService,
  MemoryService,
} from '../../../test/duckdb-memory-service';

describe('extension auto-install and auto-load', () => {
  let m: MemoryService;
  beforeEach(async () => (m = await createMemoryService({ lockDown: true })));
  afterEach(() => m.close());

  it('are turned off by lockDownDatabase', async () => {
    const rows = await m.all(
      "SELECT current_setting('autoinstall_known_extensions') AS i, current_setting('autoload_known_extensions') AS l",
    );
    expect(rows[0]).toEqual({ i: false, l: false });
  });

  it('a type from an extension gives a catalog error with no path', async () => {
    let message = '';
    try {
      await m.all("SELECT '1.1.1.1'::INET");
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('exists in the inet extension');
    expect(message).not.toContain(os.homedir());
    expect(message).not.toContain(m.dir);
  });
});
