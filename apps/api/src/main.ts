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

  // Same options the DTO specs assert against, so a request validated in a test
  // and a request served in production behave identically.
  app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));

  // Lets Nest run onModuleDestroy so PrismaService.$disconnect() closes the pool.
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 8080);

  // Bind to 0.0.0.0, not localhost: a physical phone on the same WiFi reaches
  // this machine over the LAN address, and a loopback-only bind is unreachable
  // from the device. Behind the AWS ALB this stays required too.
  const server = await app.listen(port, '0.0.0.0');

  // Outlive the ALB's idle timeout (120 s, see docs/awsdeploy-console.md Part 9).
  //
  // The ALB pools connections to the target and reuses them. Node closes an idle
  // socket after 5 s by default, while the ALB still considers it usable, so a
  // request the ALB sends on a socket Node has just closed comes back as an
  // intermittent 502 on a perfectly healthy API. Closing *after* the load
  // balancer makes the ALB retire the connection first and removes the race,
  // which is the ordering AWS recommends: the application idle timeout must be
  // larger than the load balancer's. Raising the ALB value above 130 s means
  // raising these two as well.
  server.keepAliveTimeout = 130_000;
  server.headersTimeout = 131_000;

  const logger = new Logger('Bootstrap');
  logger.log(`MoshiMoshi API listening on http://0.0.0.0:${port}`);
  logger.log(`Local:   http://localhost:${port}/health`);
  logger.log(`From a phone on the same WiFi: http://<your-LAN-IP>:${port}/health`);
}

void bootstrap();
