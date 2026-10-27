import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { CallerIdentityService, RiskScoringService } from './identity.service';

@Module({
  imports: [PrismaModule],
  providers: [RiskScoringService, CallerIdentityService],
  exports: [CallerIdentityService, RiskScoringService],
})
export class IdentityModule {}
