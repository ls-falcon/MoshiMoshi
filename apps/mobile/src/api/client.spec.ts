const mockGet = jest.fn();

// The factory is hoisted above the `mockGet` declaration by babel-jest, so it
// must not dereference `mockGet` while running. The wrapper resolves it lazily,
// at call time, when the binding is initialised.
jest.mock('axios', () => ({
  create: () => ({ get: (...args: unknown[]) => mockGet(...args) }),
}));

// eslint-disable-next-line import/first -- must stay after the hoisted jest.mock
import { fetchHealth } from './client';

describe('fetchHealth', () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  it('requests the health route and unwraps the shared envelope', async () => {
    const envelope = {
      statusCode: 200,
      data: { status: 'ok' },
      message: 'MoshiMoshi API is running',
    };
    mockGet.mockResolvedValue({ data: envelope });

    await expect(fetchHealth()).resolves.toEqual(envelope);
    expect(mockGet).toHaveBeenCalledWith('/health');
  });

  it('propagates network failures instead of swallowing them', async () => {
    mockGet.mockRejectedValue(new Error('Network Error'));

    await expect(fetchHealth()).rejects.toThrow('Network Error');
  });
});
