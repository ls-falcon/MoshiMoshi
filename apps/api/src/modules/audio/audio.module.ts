import { Module } from '@nestjs/common';

import { NoopScreeningHandoffService } from './audio-screening-port';
import { TelephonyModule } from '../telephony/telephony.module';
import { AnswerOfferService } from '../telephony/services/answer-offer.service';
import {
  NoopCallAlertService,
  NoopRobocallHandoffService,
} from './services/audio-default-ports';
import { AcousticFeatureExtractorService } from './services/acoustic-feature-extractor.service';
import { RobocallClassifierService } from './services/robocall-classifier.service';
import {
  RobocallDetectionService,
  SCREENING_HANDOFF_PORT,
} from './services/robocall-detection.service';
import { ToneDetectorService } from './services/tone-detector.service';
import {
  CALL_ALERT_PORT,
  ROBOCALL_HANDOFF_PORT,
  SilenceDetectionService,
} from './services/silence-detection.service';
import { VadProcessorService } from './services/vad-processor.service';

/**
 * Spec 005 and 006: the post-answer audio pipeline.
 *
 * Stage order, and why the dependencies run one way:
 *
 *   silence gate -> robocall detection -> screening hand-off (Spec 008)
 *
 * The gate hands over through the `RobocallHandoffPort`, which is satisfied by
 * {@link RobocallDetectionService}. The robocall stage then hands on through the
 * screening port and, only on that human path, alerts the user through the alert
 * port. Alerting deliberately lives at the end of the chain rather than at speech
 * detection: at speech detection a recording and a person are indistinguishable,
 * so alerting there would ring the phone for every robocall that reached the gate,
 * which Spec 006 RF-5 forbids.
 *
 * The dependency is one-way only: this module imports `TelephonyModule` for the
 * media stream and the Call Control commands, and nothing imports this one back,
 * so there is no cycle (arch-avoid-circular-deps).
 */
@Module({
  imports: [TelephonyModule],
  providers: [
    // Constructed through factories: each takes a defaulted config object, so
    // `design:paramtypes` would resolve to a bare `Object` that Nest cannot inject.
    { provide: VadProcessorService, useFactory: () => new VadProcessorService() },
    { provide: ToneDetectorService, useFactory: () => new ToneDetectorService() },
    { provide: RobocallClassifierService, useFactory: () => new RobocallClassifierService() },
    { provide: AcousticFeatureExtractorService, useFactory: () => new AcousticFeatureExtractorService() },

    SilenceDetectionService,
    RobocallDetectionService,

    NoopCallAlertService,
    NoopRobocallHandoffService,
    NoopScreeningHandoffService,
    { provide: CALL_ALERT_PORT, useExisting: NoopCallAlertService },
    // The robocall service satisfies the port the silence gate hands over to, so
    // the gate and the acoustic stage are wired together without either knowing
    // the other's type.
    { provide: ROBOCALL_HANDOFF_PORT, useExisting: RobocallDetectionService },
    // Spec 009 RF-2, RF-3: a human verdict now begins the answer-offer lifecycle.
    // `AnswerOfferService` lives in TelephonyModule (it needs the Call Control
    // client and the push transport) and is exported from there; aliasing it here
    // keeps the acoustic stage unaware of it, and leaves `NoopScreeningHandoffService`
    // as the seam for tests that do not want to drive the offer path.
    { provide: SCREENING_HANDOFF_PORT, useExisting: AnswerOfferService },
  ],
  exports: [
    SilenceDetectionService,
    RobocallDetectionService,
    CALL_ALERT_PORT,
    ROBOCALL_HANDOFF_PORT,
    SCREENING_HANDOFF_PORT,
  ],
})
export class AudioModule {}