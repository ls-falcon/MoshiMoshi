import { Injectable, Logger } from '@nestjs/common';

import type {
  ScreeningHandoff,
  ScreeningHandoffPort,
} from './services/robocall-detection.ports';

/**
 * Default {@link ScreeningHandoffPort}.
 *
 * Taking a call to Spec 008's live screening is that spec's work, not this one's.
 * RF-6 and RF-7 only require the acoustic stage to *decide* the caller is human
 * and hand the session on, so this logs and drops. It exists so the decision path
 * is wired and testable now, and so the Spec 008 binding is a provider swap rather
 * than a change to the robocall service.
 */
@Injectable()
export class NoopScreeningHandoffService implements ScreeningHandoffPort {
  private readonly logger = new Logger(NoopScreeningHandoffService.name);

  async beginScreening(handoff: ScreeningHandoff): Promise<void> {
    this.logger.log(
      `(screening not yet bound) ${handoff.callControlId} cleared as human ` +
        `(${handoff.reason}, ${handoff.audioFrames.length} frame(s))`,
    );
  }
}