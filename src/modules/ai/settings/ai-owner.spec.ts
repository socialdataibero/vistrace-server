import {
  AiRequestUser,
  canStoreSettings,
  serverKeyAllowed,
  settingsOwnerKey,
} from './ai-owner';

describe('settingsOwnerKey', () => {
  it.each<[string, AiRequestUser, string]>([
    ['a local account', { username: 'ana', role: 'USER' }, 'user:local:ana'],
    [
      'an Ibero account',
      { username: 'ana', source: 'ibero', role: 'USER' },
      'user:ibero:ana',
    ],
    [
      'mixed case (local); surrounding spaces are kept',
      { username: '  Ana.Perez  ' },
      'user:local:  ana.perez  ',
    ],
    [
      'mixed case (Ibero)',
      { username: 'ANA', source: 'ibero' },
      'user:ibero:ana',
    ],
    [
      'an administrator (the role plays no part)',
      { username: 'root', role: 'ADMIN' },
      'user:local:root',
    ],
    [
      'another source is local',
      { username: 'ana', source: 'IBERO' },
      'user:local:ana',
    ],
    [
      'a non-string source is local',
      { username: 'ana', source: 1 },
      'user:local:ana',
    ],
    [
      'a user name with colons stays inside its origin',
      { username: 'ibero:ana' },
      'user:local:ibero:ana',
    ],
  ])('%s', (_label, user, key) => {
    expect(settingsOwnerKey(user)).toBe(key);
  });

  it.each<[string, AiRequestUser | undefined | null]>([
    ['undefined', undefined],
    ['null', null],
    ['no user name', { role: 'ADMIN', source: 'ibero' }],
    ['an empty user name', { username: '' }],
    ['a blank user name', { username: ' \t\n ' }],
    ['a number', { username: 42 }],
    ['an object (query operator)', { username: { $ne: null } }],
    ['an array', { username: ['ana'] }],
  ])('%s -> null', (_label, user) => {
    expect(settingsOwnerKey(user)).toBeNull();
  });

  it('a local and an Ibero account with the same user name never share a key', () => {
    const local = settingsOwnerKey({ username: 'ana' });
    const ibero = settingsOwnerKey({ username: 'ana', source: 'ibero' });
    expect(local).not.toBeNull();
    expect(ibero).not.toBeNull();
    expect(local).not.toBe(ibero);
  });

  it('the same account gets the same key whatever its case or role', () => {
    const keys = new Set([
      settingsOwnerKey({ username: 'ana', role: 'USER' }),
      settingsOwnerKey({ username: 'ANA', role: 'ADMIN' }),
      settingsOwnerKey({ username: 'Ana' }),
    ]);
    expect([...keys]).toEqual(['user:local:ana']);
  });

  it('user names that only differ by surrounding spaces are different accounts', () => {
    // Accounts are told apart by their lower-cased name only, not trimmed.
    const keys = ['ana', 'ana ', ' ana', 'ana\t'].map((username) =>
      settingsOwnerKey({ username }),
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys[1]).toBe('user:local:ana ');
  });
});

describe('canStoreSettings', () => {
  it.each<[string, AiRequestUser]>([
    ['a local account', { username: 'ana', role: 'USER' }],
    ['an Ibero account', { username: 'ana', source: 'ibero', role: 'USER' }],
    ['an administrator', { username: 'root', role: 'ADMIN' }],
    [
      'a name that only contains the visitor domain',
      { username: 'ana@public.ibero-data.org' },
    ],
  ])('%s may store settings', (_label, user) => {
    expect(canStoreSettings(user)).toBe(true);
  });

  it.each<[string, AiRequestUser | undefined | null]>([
    ['a visitor', { username: 'v-42@public.ibero-data', role: 'USER' }],
    [
      'an Ibero visitor',
      { username: 'v-42@public.ibero-data', source: 'ibero' },
    ],
    ['a visitor in capitals', { username: 'V-42@PUBLIC.IBERO-DATA' }],
    ['a visitor with spaces', { username: ' v-42@public.ibero-data \n' }],
    ['no account', undefined],
    ['null', null],
    ['a blank user name', { username: '   ' }],
    ['a non-string user name', { username: 7 }],
  ])('%s may not', (_label, user) => {
    expect(canStoreSettings(user)).toBe(false);
  });
});

describe('serverKeyAllowed', () => {
  it.each<[string | undefined, boolean]>([
    [undefined, false],
    ['', false],
    ['   ', false],
    ['false', false],
    ['0', false],
    ['1', false],
    ['yes', false],
    ['truee', false],
    ['true', true],
    ['TRUE', true],
    [' True \n', true],
  ])('AI_USE_SERVER_KEY=%p -> %p', (value, allowed) => {
    const env: NodeJS.ProcessEnv =
      value === undefined ? {} : { AI_USE_SERVER_KEY: value };
    expect(serverKeyAllowed(env)).toBe(allowed);
  });

  describe('reads process.env by default', () => {
    const saved = process.env.AI_USE_SERVER_KEY;

    afterEach(() => {
      if (saved === undefined) delete process.env.AI_USE_SERVER_KEY;
      else process.env.AI_USE_SERVER_KEY = saved;
    });

    it('off when unset, on with true', () => {
      delete process.env.AI_USE_SERVER_KEY;
      expect(serverKeyAllowed()).toBe(false);
      process.env.AI_USE_SERVER_KEY = 'true';
      expect(serverKeyAllowed()).toBe(true);
    });
  });
});
