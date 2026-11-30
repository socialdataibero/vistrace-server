import { IberoSessionChecker } from './ibero-session-checker';

describe('IberoSessionChecker', () => {
  const realFetch = global.fetch;
  beforeEach(() => { process.env.IBERO_API_URL = 'http://ibero.test'; });
  afterEach(() => { global.fetch = realFetch; });

  function answer(success: boolean) {
    global.fetch = jest.fn(() => Promise.resolve(new Response(JSON.stringify({ success }), { status: 200 }))) as any;
  }

  it('asks Ibero Data and caches an active answer for a minute', async () => {
    const checker = new IberoSessionChecker();
    answer(true);
    expect(await checker.isActive('t', 0)).toBe(true);
    answer(false);
    expect(await checker.isActive('t', 30_000)).toBe(true);
    expect(await checker.isActive('t', 61_000)).toBe(false);
  });

  it('rejects a revoked session right away', async () => {
    answer(false);
    expect(await new IberoSessionChecker().isActive('t', 0)).toBe(false);
  });

  it('keeps a recently confirmed session during an Ibero Data outage, but not forever', async () => {
    const checker = new IberoSessionChecker();
    answer(true);
    await checker.isActive('t', 0);
    global.fetch = jest.fn(() => Promise.reject(new Error('down'))) as any;
    expect(await checker.isActive('t', 5 * 60_000)).toBe(true);
    expect(await checker.isActive('t', 11 * 60_000)).toBe(false);
    expect(await new IberoSessionChecker().isActive('other', 0)).toBe(false);
  });
});
