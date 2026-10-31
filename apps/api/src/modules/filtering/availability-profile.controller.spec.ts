import { AvailabilityProfileController } from './availability-profile.controller';
import type { AvailabilityProfileService } from './services/availability-profile.service';

const USER_ID = 42;

function harness() {
  const profiles = {
    getProfile: jest.fn().mockResolvedValue('AVAILABLE'),
    setProfile: jest.fn().mockImplementation(async (_id: number, profile: string) => profile),
  };
  const controller = new AvailabilityProfileController(
    profiles as unknown as AvailabilityProfileService,
  );
  const request = { user: { user_id: USER_ID } } as never;

  return { controller, profiles, request };
}

describe('AvailabilityProfileController (Spec 022)', () => {
  it('reads the profile of the token subject, never a request parameter (RF-18)', async () => {
    const { controller, profiles, request } = harness();

    const result = await controller.get(request);

    expect(result.data).toBe('AVAILABLE');
    expect(profiles.getProfile).toHaveBeenCalledWith(USER_ID);
  });

  it('persists the selected profile for the token subject (RF-1, RF-10)', async () => {
    const { controller, profiles, request } = harness();

    const result = await controller.set(request, { profile: 'STRICT' });

    expect(result.data).toBe('STRICT');
    expect(profiles.setProfile).toHaveBeenCalledWith(USER_ID, 'STRICT');
  });
});
