/**
 * Deterministic environment for the e2e suite.
 *
 * Imported *before* `AppModule` so `ConfigModule.forRoot()` observes these
 * values. They are the test's own values, never real credentials: the JWT secret
 * only has to be present so `AuthService.issueSessionTokens` signs instead of
 * refusing, and the country keeps national-format normalization reproducible
 * regardless of a developer's local `.env` (RF-3).
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'e2e-test-secret';
process.env.JWT_ACCESS_TTL = process.env.JWT_ACCESS_TTL || '900s';
process.env.JWT_REFRESH_TTL = process.env.JWT_REFRESH_TTL || '604800s';
process.env.DEFAULT_COUNTRY_CODE = process.env.DEFAULT_COUNTRY_CODE || 'PE';
