// Who may call each /ai/settings endpoint (no HTTP server is started).
import { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../../../shared/auth/guards/roles.guard';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { UserRoleEnum } from '../../users/enums/user-role.enum';
import { AiSettingsController } from './ai-settings.controller';
import type { AiSettingsService } from './ai-settings.service';

type Handler = 'get' | 'save' | 'remove' | 'test';

const proto = AiSettingsController.prototype;
const ADMIN_ONLY: Handler[] = ['save', 'remove', 'test'];

function contextFor(
  handler: Handler,
  user: Record<string, unknown> | undefined,
): ExecutionContext {
  return {
    getHandler: () => proto[handler],
    getClass: () => AiSettingsController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

describe('AiSettingsController', () => {
  const guard = new RolesGuard(new Reflector());

  it('the whole controller requires a signed-in user', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AiSettingsController)).toEqual([
      JwtAuthGuard,
    ]);
  });

  it.each(ADMIN_ONLY)(
    '%s is marked ADMIN and guarded by RolesGuard',
    (name) => {
      expect(Reflect.getMetadata('roles', proto[name])).toEqual([
        UserRoleEnum.ADMIN,
      ]);
      expect(Reflect.getMetadata(GUARDS_METADATA, proto[name])).toEqual([
        RolesGuard,
      ]);
    },
  );

  it('get has no role restriction', () => {
    const name: Handler = 'get';
    expect(Reflect.getMetadata('roles', proto[name])).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, proto[name])).toBeUndefined();
    expect(guard.canActivate(contextFor('get', { role: 'USER' }))).toBe(true);
  });

  describe.each(ADMIN_ONLY)('RolesGuard on %s', (name) => {
    it.each([
      ['USER', { role: UserRoleEnum.USER }],
      ['MANAGER', { role: UserRoleEnum.MANAGER }],
      ['no role', { username: 'x' }],
    ])('denies %s', (_label, user) => {
      expect(guard.canActivate(contextFor(name, user))).toBe(false);
    });

    it('denies a missing user', () => {
      expect(guard.canActivate(contextFor(name, undefined))).toBe(false);
    });

    it('allows ADMIN', () => {
      expect(
        guard.canActivate(contextFor(name, { role: UserRoleEnum.ADMIN })),
      ).toBe(true);
    });
  });

  describe('handlers', () => {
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

    it.each([
      [{ role: 'ADMIN' }, true],
      [{ role: 'USER' }, false],
      [{ role: 'MANAGER' }, false],
      [undefined, false],
    ])('get(%p) asks for canEdit=%p', async (user, canEdit) => {
      await expect(controller.get({ user })).resolves.toBe('view');
      expect(service.getView).toHaveBeenCalledWith(canEdit);
    });

    it('save forwards the dto and the username', async () => {
      const dto = { provider: 'openai' as const, model: 'gpt-x' };
      await expect(
        controller.save({ user: { role: 'ADMIN', username: 'ana' } }, dto),
      ).resolves.toBe('saved');
      expect(service.save).toHaveBeenCalledWith(dto, 'ana');

      await controller.save({ user: { role: 'ADMIN' } }, dto);
      expect(service.save).toHaveBeenLastCalledWith(dto, '');
    });

    it('remove and test call the service', async () => {
      await expect(controller.remove()).resolves.toBe('removed');
      const dto = { provider: 'ollama' as const, baseUrl: 'http://x' };
      await expect(controller.test(dto)).resolves.toBe('tested');
      expect(service.test).toHaveBeenCalledWith(dto);
    });
  });
});
