describe('API_BASE_URL', () => {
  const ORIGINAL_ENV = process.env.EXPO_PUBLIC_API_BASE_URL;

  afterEach(() => {
    if (ORIGINAL_ENV === undefined) {
      delete process.env.EXPO_PUBLIC_API_BASE_URL;
    } else {
      process.env.EXPO_PUBLIC_API_BASE_URL = ORIGINAL_ENV;
    }
    jest.resetModules();
  });

  function loadEnv(override: string | undefined): string {
    if (override === undefined) {
      delete process.env.EXPO_PUBLIC_API_BASE_URL;
    } else {
      process.env.EXPO_PUBLIC_API_BASE_URL = override;
    }
    let resolved = '';
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- re-import is the point of isolateModules
      resolved = require('./env').API_BASE_URL;
    });
    return resolved;
  }

  it('uses the configured LAN URL when provided', () => {
    expect(loadEnv('http://10.0.0.5:8080')).toBe('http://10.0.0.5:8080');
  });

  it('falls back to the dev LAN default when unset', () => {
    expect(loadEnv(undefined)).toBe('http://192.168.1.38:8080');
  });

  it('falls back to the dev LAN default when blank', () => {
    expect(loadEnv('   ')).toBe('http://192.168.1.38:8080');
  });

  it('strips trailing slashes so paths do not double up', () => {
    expect(loadEnv('http://10.0.0.5:8080///')).toBe('http://10.0.0.5:8080');
  });
});
