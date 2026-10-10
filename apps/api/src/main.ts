import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { VALIDATION_PIPE_OPTIONS } from './common/validation-pipe.options';

async function bootstrap(): Promise<void> {
  // `rawBody` is required by the Telnyx webhook guard (Spec 004 RF-16): the
  // Ed25519 signature is computed over the exact bytes Telnyx sent, so the parsed
  // JSON object is not enough. Nest still parses the body for every other route.
  const app = await NestFactory.create(AppModule, { rawBody: true });

  // Spec 005 RF-1: the media WebSocket shares this HTTP server (see
  // `MediaStreamServer`), so the AWS ALB can route `wss://.../media` to the same
  // target group. Nothing to register here: the server binds to the framework's
  // HTTP server during bootstrap, so no Nest WebSocket adapter is needed.
  // Same options the DTO specs assert against, so a request validated in a test
  // and a request served in production behave identically.
  app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));

  // Lets Nest run onModuleDestroy so PrismaService.$disconnect() closes the pool.
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 8080);

  // Bind to 0.0.0.0, not localhost: a physical phone on the same WiFi reaches
  // this machine over the LAN address, and a loopback-only bind is unreachable
  // from the device. Behind the AWS ALB this stays required too.
  await app.listen(port, '0.0.0.0');

  const logger = new Logger('Bootstrap');
  logger.log(`MoshiMoshi API listening on http://0.0.0.0:${port}`);
  logger.log(`Local:   http://localhost:${port}/health`);
  logger.log(`From a phone on the same WiFi: http://<your-LAN-IP>:${port}/health`);
}

void bootstrap();
