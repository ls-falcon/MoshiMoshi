import { Module } from '@nestjs/common';

import { BlockedPrefixController } from './blocked-prefix.controller';
import { AvailabilityProfileController } from './availability-profile.controller';
import { PersonalListController } from './personal-list.controller';
import { TemporaryExceptionController } from './temporary-exception.controller';
import { AvailabilityProfileService } from './services/availability-profile.service';
import { BlockedPrefixService } from './services/blocked-prefix.service';
import { PersonalListService } from './services/personal-list.service';
import { PersonalListSignalingFilterService } from './services/personal-list-signaling-filter.service';
import { SignalingPrefixFilterService } from './services/signaling-prefix-filter.service';
import { TemporaryExceptionService } from './services/temporary-exception.service';

/**
 * Spec 007: the prefix blocklist and the pre-answer signaling filter.
 *
 * ## Why this module imports nothing
 *
 * The dependency runs one way: `TelephonyModule` imports this module and injects
 * {@link SignalingPrefixFilterService} into the webhook controller, which is what
 * runs the normative pre-answer decision (AGENTS.md §8).
 *
 * This module therefore imports **no** other feature module. `TelnyxCallControl`
 * lives in telephony and importing it back would close a cycle that Nest cannot
 * instantiate. The alternative was to make the filter own the reject call, but a
 * policy component that also holds a transport is harder to test and needs a
 * live client in every unit test. So the filter decides, and the controller —
 * which already holds the transport — acts. The result is that the filter is a
 * pure decision over Prisma data.
 */
@Module({
  controllers: [
    BlockedPrefixController,
    PersonalListController,
    TemporaryExceptionController,
    AvailabilityProfileController,
  ],
  providers: [
    BlockedPrefixService,
    PersonalListService,
    PersonalListSignalingFilterService,
    SignalingPrefixFilterService,
    TemporaryExceptionService,
    AvailabilityProfileService,
  ],
  exports: [
    BlockedPrefixService,
    PersonalListService,
    PersonalListSignalingFilterService,
    SignalingPrefixFilterService,
    TemporaryExceptionService,
    AvailabilityProfileService,
  ],
})
export class FilteringModule {}