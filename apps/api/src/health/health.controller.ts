import { Controller, Get } from '@nestjs/common';

import type { ApiResponse } from '@moshimoshi/shared';

@Controller()
export class HealthController {
  /**
   * Liveness probe. Deliberately does not touch the database, so an ALB or local
   * check distinguishes "process is up" from "database is reachable" — use
   * `GET /health/ready` for that distinction once the read replica exists.
   */
  @Get('health')
  health(): ApiResponse<{ status: string }> {
    return {
      statusCode: 200,
      data: { status: 'ok' },
      message: 'MoshiMoshi API is running',
    };
  }
}
