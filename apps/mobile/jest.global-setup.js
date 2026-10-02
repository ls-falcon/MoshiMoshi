/**
 * Pins the timezone for the whole mobile test run, before any worker starts.
 *
 * `formatCallTime` decides "today" and "yesterday" from the device's *local*
 * calendar day, which is correct on a real phone but makes assertions depend on
 * the timezone of the machine running the suite. Without this the same commit
 * passes under UTC and fails under `America/Lima` (UTC-5), where an evening UTC
 * timestamp is already the next local day — for example `2026-10-02T00:05Z`
 * renders as "Ayer, 19:05" rather than "Hoy, 00:05".
 *
 * This lives in `globalSetup` rather than `setupFiles` on purpose: workers
 * inherit the environment at spawn time, whereas assigning `process.env.TZ` inside
 * a worker does not reliably override a timezone the OS or shell already
 * established. Setting it here, before Jest forks anything, makes the run
 * deterministic regardless of how the host is configured.
 *
 * UTC is chosen because every fixture timestamp uses an explicit `Z` suffix, so
 * the expected local rendering is obvious by inspection.
 */
module.exports = async function pinTimezone() {
  process.env.TZ = 'UTC';
};