import { Logger } from '@nestjs/common';
import { PasswordHasherService } from './password-hasher.service';

describe('PasswordHasherService', () => {
  let service: PasswordHasherService;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    service = new PasswordHasherService();
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /**
   * Collects every argument string handed to any Logger method.
   * Nest's Logger appends the context as a trailing argument, so a naive
   * String(arg) over the whole call is not enough; each argument is stringified.
   */
  function loggedText(): string {
    return [...logSpy.mock.calls]
      .flat()
      .map((arg) => (typeof arg === 'string' ? arg : String(arg)))
      .join(' ');
  }

  it('hashes a plaintext password into an Argon2id hash', async () => {
    const rawPassword = 'MySecretPassword123';
    const hash = await service.hashPassword(rawPassword);

    expect(hash).toBeDefined();
    expect(typeof hash).toBe('string');
    expect(hash).toContain('$argon2id$');
    expect(hash).not.toEqual(rawPassword);
  });

  it('produces unique hashes for the same password due to random salting', async () => {
    const rawPassword = 'MySecretPassword123';
    const hash1 = await service.hashPassword(rawPassword);
    const hash2 = await service.hashPassword(rawPassword);

    expect(hash1).not.toEqual(hash2);
  });

  it('verifies a correct password against its Argon2id hash', async () => {
    const rawPassword = 'MySecretPassword123';
    const hash = await service.hashPassword(rawPassword);

    const isValid = await service.verifyPassword(rawPassword, hash);
    expect(isValid).toBe(true);
  });

  it('rejects an incorrect password against an Argon2id hash', async () => {
    const rawPassword = 'MySecretPassword123';
    const wrongPassword = 'WrongPassword456';
    const hash = await service.hashPassword(rawPassword);

    const isValid = await service.verifyPassword(wrongPassword, hash);
    expect(isValid).toBe(false);
  });

  it('never logs the plaintext password or the hash when hashing', async () => {
    const rawPassword = 'MySecretPassword123';
    const hash = await service.hashPassword(rawPassword);

    expect(logSpy).toHaveBeenCalled();
    expect(loggedText()).not.toContain(rawPassword);
    expect(loggedText()).not.toContain(hash);
  });

  it('never logs the plaintext password or the hash on a successful verification', async () => {
    const rawPassword = 'MySecretPassword123';
    const hash = await service.hashPassword(rawPassword);
    logSpy.mockClear();

    await service.verifyPassword(rawPassword, hash);

    expect(loggedText()).not.toContain(rawPassword);
    expect(loggedText()).not.toContain(hash);
  });

  it('never logs the attempted password on a failed verification', async () => {
    const rawPassword = 'MySecretPassword123';
    const wrongPassword = 'WrongPassword456';
    const hash = await service.hashPassword(rawPassword);
    logSpy.mockClear();

    await service.verifyPassword(wrongPassword, hash);

    expect(loggedText()).not.toContain(wrongPassword);
    expect(loggedText()).not.toContain(rawPassword);
    expect(loggedText()).not.toContain(hash);
  });

  it('treats a malformed hash as a mismatch without throwing', async () => {
    const isValid = await service.verifyPassword('MySecretPassword123', 'not-an-argon2-hash');
    expect(isValid).toBe(false);
  });
});
