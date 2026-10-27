import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';

@Injectable()
export class VoicemailService {
  private readonly logger = new Logger(VoicemailService.name);

  constructor(private readonly prisma: PrismaService) {}

  async store(callId: number, durationSeconds: number): Promise<void> {
    try {
      await this.prisma.voicemail.create({
        data: {
          call_id: callId,
          duration_seconds: durationSeconds,
        },
      });
    } catch (err) {
      this.logger.warn(`voicemail store failed for call ${callId}: ${(err as Error).message}`);
      throw err;
    }
  }
}
