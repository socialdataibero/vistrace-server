// Who may call each /ai/settings endpoint and what reaches the service (no
// HTTP server is started). Every signed-in account manages its own settings,
// so no handler needs a role; the service gets the account from req.user.
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { UserRoleEnum } from '../../users/enums/user-role.enum';
import type { AiRequestUser } from './ai-owner';
import { AiSettingsController } from './ai-settings.controller';
import type { AiSettingsService } from './ai-settings.service';

type Handler = 'get' | 'save' | 'remove' | 'test';

const proto = AiSettingsController.prototype;
const HANDLERS: Handler[] = ['get', 'save', 'remove', 'test'];

/** The accounts a request may carry (the JWT strategy's req.user). */
const USERS: Array<[string, AiRequestUser | undefined]> = [
  ['a local account', { username: 'ana', role: UserRoleEnum.USER }],
  [
    'an Ibero account',
    { username: 'ana', source: 'ibero', role: UserRoleEnum.USER },
  ],
  ['an administrator', { username: 'root', role: UserRoleEnum.ADMIN }],
  ['a visitor', { username: 'v-1@public.ibero-data', role: UserRoleEnum.USER }],
  ['no account', undefined],
];

describe('AiSettingsController', () => {
  it('the whole controller requires a signed-in user', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AiSettingsController)).toEqual([
      JwtAuthGuard,
    ]);
  });

  it.each(HANDLERS)('%s needs no role and has no guard of its own', (name) => {
    expect(Reflect.getMetadata('roles', proto[name])).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, proto[name])).toBeUndefined();
  });

  it.each<[Handler, number]>([
    ['save', 20],
    ['remove', 20],
    ['test', 10],
  ])('%s keeps its limit of %i requests per minute', (name, limit) => {
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', proto[name])).toBe(
      limit,
    );
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', proto[name])).toBe(
      60_000,
    );
  });

  describe('every handler forwards req.user', () => {
    const service = {
      getView: jest.fn().mockResolvedValue('view'),
      save: jest.fn().mockResolvedValue('saved'),
      remove: jest.fn().mockResolvedValue('removed'),
      test: jest.fn().mockResolvedValue('tested'),
    };
    const controller = new AiSettingsController(
      service as unknown as AiSettingsService,
    );

    beforeEach(() => jest.clearAllMocks());

    it.each(USERS)('get with %s', async (_label, user) => {
      await expect(controller.get({ user })).resolves.toBe('view');
      expect(service.getView).toHaveBeenCalledTimes(1);
      expect(service.getView.mock.calls[0]).toHaveLength(1);
      expect(service.getView.mock.calls[0][0]).toBe(user);
    });

    it.each(USERS)('save with %s', async (_label, user) => {
      const dto = { provider: 'openai' as const, model: 'gpt-x' };
      await expect(controller.save({ user }, dto)).resolves.toBe('saved');
      expect(service.save).toHaveBeenCalledTimes(1);
      expect(service.save.mock.calls[0]).toHaveLength(2);
      expect(service.save.mock.calls[0][0]).toBe(dto);
      expect(service.save.mock.calls[0][1]).toBe(user);
    });

    it.each(USERS)('remove with %s', async (_label, user) => {
      await expect(controller.remove({ user })).resolves.toBe('removed');
      expect(service.remove).toHaveBeenCalledTimes(1);
      expect(service.remove.mock.calls[0]).toHaveLength(1);
      expect(service.remove.mock.calls[0][0]).toBe(user);
    });

    it.each(USERS)('test with %s', async (_label, user) => {
      const dto = { provider: 'ollama' as const, baseUrl: 'http://x' };
      await expect(controller.test({ user }, dto)).resolves.toBe('tested');
      expect(service.test).toHaveBeenCalledTimes(1);
      expect(service.test.mock.calls[0]).toHaveLength(2);
      expect(service.test.mock.calls[0][0]).toBe(dto);
      expect(service.test.mock.calls[0][1]).toBe(user);
    });
  });
});
