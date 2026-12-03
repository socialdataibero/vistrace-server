import { Logger } from '@nestjs/common';
import { AiService } from './ai.service';

describe('AiService provider failures', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps provider diagnostics in server logs', async () => {
    const detail = 'Provider failed: --system-prompt private context; key=secret';
    const error = new Error(detail);
    const service = new AiService();
    jest.spyOn(service as any, 'getClient').mockReturnValue({ messages: { create: jest.fn().mockRejectedValue(error) } });
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(service.chat({ messages: [{ role: 'user', content: 'Hello' }] })).rejects.toMatchObject({
      status: 500, response: { message: 'No se pudo completar la consulta de IA. Inténtalo de nuevo.' },
    });
    expect(log).toHaveBeenCalledWith('AI provider request failed', error.stack);
  });
});
