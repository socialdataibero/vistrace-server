import { Logger } from '@nestjs/common';
import { AiService } from './ai.service';
import { ClaudeCliClient } from './claude-cli.client';

describe('AiService provider failures', () => {
  const oldProvider = process.env.AI_PROVIDER;
  afterEach(() => {
    jest.restoreAllMocks();
    if (oldProvider === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = oldProvider;
  });

  it.each(['claude-cli', 'anthropic'])('keeps %s provider diagnostics in server logs', async (provider) => {
    process.env.AI_PROVIDER = provider;
    const detail = 'Provider failed: --system-prompt private context; key=secret';
    const error = new Error(detail);
    const service = new AiService();
    if (provider === 'claude-cli') jest.spyOn(ClaudeCliClient.prototype, 'run').mockRejectedValue(error);
    else jest.spyOn(service as any, 'getClient').mockReturnValue({ messages: { create: jest.fn().mockRejectedValue(error) } });
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(service.chat({ messages: [{ role: 'user', content: 'Hello' }] })).rejects.toMatchObject({
      status: 500, response: { message: 'No se pudo completar la consulta de IA. Inténtalo de nuevo.' },
    });
    expect(log).toHaveBeenCalledWith('AI provider request failed', error.stack);
  });
});
