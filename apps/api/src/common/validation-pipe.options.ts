import { ValidationPipeOptions } from '@nestjs/common';

/**
 * Single source of truth for the global `ValidationPipe` configuration.
 *
 * Task 11 wires this into `main.ts`; the DTO specs drive it through a testing
 * module so the asserted HTTP behaviour cannot drift from what the app will
 * actually serve.
 *
 * - `transform` runs `@Transform` hooks, so E.164 normalisation happens before
 *   duplicate checks (RF-3).
 * - `whitelist` + `forbidNonWhitelisted` reject undeclared properties instead of
 *   silently dropping them, so a typo in a field name surfaces as a 400 rather
 *   than a request that quietly loses data.
 * - `enableImplicitConversion` stays off: implicit conversion would coerce
 *   `telephoneNumber` to a number and break the string contract the E.164
 *   validator relies on.
 */
export const VALIDATION_PIPE_OPTIONS: ValidationPipeOptions = {
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: false },
};
