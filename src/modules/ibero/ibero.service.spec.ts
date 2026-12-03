import { IberoService } from './ibero.service';
import { PublishAnalysisDto } from './dto/publish-analysis.dto';
import { validate } from 'class-validator';

describe('IberoService publish version', () => {
  const oldUrl = process.env.IBERO_API_URL;
  const dto = {
    apiUrl: 'http://localhost:3200', publishToken: 'publish-token', organizationId: 'o1', datasetId: 'd1',
    analysisId: 'a1', analysisEditVersion: 3, sql: 'SELECT 1', title: 'Analysis', slug: 'analysis',
    folder: 'vistrace', sourceResourceId: 'r1', recipe: {},
  };
  let fetchMock: jest.SpyInstance;
  const duckdb = { assertQueryAccess: jest.fn(), exportQueryToParquet: jest.fn().mockResolvedValue(Buffer.from('PAR1')) };

  beforeEach(() => {
    process.env.IBERO_API_URL = dto.apiUrl;
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => {
    fetchMock.mockRestore();
    if (oldUrl === undefined) delete process.env.IBERO_API_URL;
    else process.env.IBERO_API_URL = oldUrl;
  });

  it('sends If-Match on updates and preserves a stale_edit conflict', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: 'stale_edit', message: 'Reload before saving.' }), { status: 409 }));
    await expect(new IberoService(duckdb as any).publishAnalysis(dto as any, 'laba')).rejects.toMatchObject({
      status: 409, response: { code: 'stale_edit' },
    });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/a1$/), expect.objectContaining({
      method: 'PUT', headers: { Authorization: 'Bearer publish-token', 'If-Match': '"3"' },
    }));
  });

  it('does not send an update version when creating an analysis', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: 'new', editVersion: 0 })));
    await expect(new IberoService(duckdb as any).publishAnalysis({ ...dto, analysisId: undefined } as any, 'laba'))
      .resolves.toMatchObject({ editVersion: 0 });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer publish-token' } });
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty('If-Match');
  });

  it.each([-1, 1.5, '3'])('rejects an invalid edit version %s', async (version) => {
    const errors = await validate(Object.assign(new PublishAnalysisDto(), { analysisEditVersion: version }));
    expect(errors.some((error) => error.property === 'analysisEditVersion')).toBe(true);
  });
});
