import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { AddPrefixDto } from './dto/add-prefix.dto';
import { BlockedPrefixService } from './services/blocked-prefix.service';
import type { AddPrefixResult, BlockedPrefixView } from './services/blocked-prefix.service';

/** `request.user` once `JwtAuthGuard` has admitted the request. */
interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/**
 * Spec 007 RF-1, RF-14: the authenticated prefix blocklist.
 *
 * Every route reads the user from the verified token and takes **no** user
 * parameter, so there is no request-controlled input that could reach another
 * account's rules — the same scoping discipline the call history endpoint uses.
 *
 * Validation messages are Spanish because they are shown verbatim in the mobile
 * form (RF-20); the stored statuses stay English.
 */
@ApiTags('prefixes')
@ApiBearerAuth()
@Controller('prefixes')
@UseGuards(JwtAuthGuard)
export class BlockedPrefixController {
  constructor(private readonly blockedPrefixes: BlockedPrefixService) {}

  @Get()
  @ApiOperation({ summary: 'Lista los prefijos bloqueados del usuario autenticado' })
  @ApiResponse({ status: 200, description: 'Prefijos bloqueados obtenidos.' })
  async list(@Req() request: AuthenticatedRequest): Promise<ApiEnvelope<BlockedPrefixView[]>> {
    const data = await this.blockedPrefixes.listPrefixes(request.user.user_id);

    return {
      statusCode: 200,
      data,
      message: 'Prefijos bloqueados obtenidos correctamente.',
    };
  }

  @Post()
  @ApiOperation({ summary: 'Registra un prefijo bloqueado para un país' })
  @ApiResponse({ status: 201, description: 'Prefijo registrado.' })
  async create(
    @Req() request: AuthenticatedRequest,
    @Body() dto: AddPrefixDto,
  ): Promise<ApiEnvelope<AddPrefixResult>> {
    const data = await this.blockedPrefixes.addPrefix(
      request.user.user_id,
      dto.countryCode,
      dto.prefix,
    );

    return {
      statusCode: 201,
      data,
      message:
        data.subsumedIds.length > 0
          ? 'Prefijo bloqueado registrado y reemplazó a los prefijos más específicos.'
          : 'Prefijo bloqueado registrado correctamente.',
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Elimina un prefijo bloqueado del usuario autenticado' })
  @ApiResponse({ status: 200, description: 'Prefijo eliminado.' })
  @ApiResponse({ status: 404, description: 'El prefijo no existe o no pertenece al usuario.' })
  async remove(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseIntPipe) prefixId: number,
  ): Promise<ApiEnvelope<null>> {
    const removed = await this.blockedPrefixes.deletePrefix(request.user.user_id, prefixId);

    if (!removed) {
      // Covers both "does not exist" and "belongs to somebody else". Distinguishing
      // them would confirm the existence of another user's id (RF-5).
      throw new NotFoundException('Prefijo bloqueado no encontrado.');
    }

    return {
      statusCode: 200,
      data: null,
      message: 'Prefijo bloqueado eliminado correctamente.',
    };
  }
}