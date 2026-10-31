import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { FilteringModule } from '../filtering/filtering.module';
import { CallerIdentityService, RiskScoringService } from './identity.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/**
 * Spec 016 owns the reputation read side; Spec 023 adds the write side.
 *
 * `FilteringModule` is imported for `PersonalListService`, which is how a report is
 * refused for a whitelisted number without the reports module ever reading the
 * list itself — it only asks the same keyed-membership question signalling asks.
 */
@Module({
  imports: [PrismaModule, FilteringModule],
  controllers: [ReportsController],
  providers: [RiskScoringService, CallerIdentityService, ReportsService],
  exports: [CallerIdentityService, RiskScoringService, ReportsService],
})
export class IdentityModule {}
