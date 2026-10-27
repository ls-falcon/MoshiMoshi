import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { SyncPersonalListsDto } from './dto/sync-personal-lists.dto';
import { PersonalListService } from './services/personal-list.service';
import type { PersonalListSyncResult } from './services/personal-list.service';

/** `request.user` once `JwtAuthGuard` has admitted the request. */
interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/**
 * Spec 015 RF-11, RF-12, RF-13, RF-24: personal-list synchronization.
 *
 * The two routes are the only list surface the cloud exposes. Neither accepts
 * nor returns a phone number: the key is per-user and the delta carries hashes
 * only, so a response cannot be replayed into the list contents (RF-24).
 */
@ApiTags('personal-lists')
@ApiBearerAuth()
@Controller('personal-lists')
@UseGuards(JwtAuthGuard)
export class PersonalListController {
  constructor(private readonly personalLists: PersonalListService) {}

  /**
   * The device hashes locally with this value, so it must travel over TLS and
   * only to the authenticated owner. It is derived per user, never the master
   * secret, and the device keeps it in memory only (Task 3 note).
   */
  @Get('key')
  @ApiOperation({ summary: 'Obtiene la clave de hashing de las listas del usuario' })
  @ApiResponse({ status: 200, description: 'Clave de listas obtenida.' })
  @ApiResponse({ status: 503, description: 'La sincronización no está configurada.' })
  getKey(@Req() request: AuthenticatedRequest): ApiEnvelope<{ key: string }> {
    return {
      statusCode: 200,
      data: { key: this.personalLists.keyForUser(request.user.user_id) },
      message: 'Clave de listas obtenida correctamente.',
    };
  }

  /**
   * Idempotent delta sync (RF-12, RF-13). A repeated batch is a no-op, so a
   * retry after a dropped response cannot duplicate or resurrect an entry.
   */
  @Post('sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sincroniza un lote de cambios de las listas personales' })
  @ApiResponse({ status: 200, description: 'Cambios aplicados.' })
  @ApiResponse({ status: 400, description: 'Lote inválido o límite de lista alcanzado.' })
  async sync(
    @Req() request: AuthenticatedRequest,
    @Body() dto: SyncPersonalListsDto,
  ): Promise<ApiEnvelope<PersonalListSyncResult>> {
    const data = await this.personalLists.sync(request.user.user_id, dto.changes);

    return {
      statusCode: 200,
      data,
      message: 'Listas sincronizadas correctamente.',
    };
  }
}
