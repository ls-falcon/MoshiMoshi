# Implementation Alternatives

Alternatives to the way current functionalities are implemented. Each entry states
what it replaces, how it works, and the trade-off. Nothing here is a defect in the
current implementation — these are equivalent (or partial) designs with different
cost profiles, kept so a future iteration can swap with intent. Spec references are
the active spec (014) unless noted.

## 1. `link_to` + `bridge_intent` on dial (replaces dial → answered-webhook → transfer)

- **Replaces:** the bridge step of `DeviceSipBridgeService` — currently three steps
  (`POST /v2/calls` dial, wait for the device leg's `call.answered` webhook, then
  `POST /calls/{id}/actions/transfer`).
- **How it works:** the dial itself carries the bridge target:
  `POST /v2/calls` with `link_to: <caller_call_control_id>`,
  `bridge_intent: true`, `bridge_on_answer: true`. Telnyx links the device leg to
  the caller leg *before* either answers and bridges them automatically the moment
  the device answers. Both legs share the same call session id, so a hangup on one
  leg ends the session — the backend no longer relays hangups.
- **Gains:**
  - One command instead of command + webhook-wait + command; the
    `notifyDeviceLegAnswered` resolver, the ownership guard and the 10 s answer
    race in `DeviceSipBridgeService` largely disappear.
  - Audio joins at answer — no transfer round-trip; directly helps the 2 s
    answer-to-audio budget (RF-15).
  - Documented `bridge_intent` behaviour: the `from` of the dial is overwritten by
    the linked call's `from`, so the device sees the **original caller's number**
    instead of the user's `telnyx_number`;
  - Hangup propagation is platform-owned (lifelinked session) instead of two
    explicit hangup relays.
- **Costs / risks:**
  - If the bridge intent misbehaves there is no mid-call recovery surface; the
    transfer path fails with the caller leg still active and may be retried.
  - Native behaviour (session linking, caller-ID overwrite) is documented but not
    yet exercised in this codebase; current transport path is fully covered by
    tests and handles named failure reasons (`device_unanswered`,
    `telnyx_rejected`, …).
- **Swappable:** yes, locally. Consent POST, credential recovery from
  `telephonyTokenLog`, screening and webhook IDs are unchanged; only
  `DeviceSipBridgeService.bridgeCallerToUserDevice` and its fake
  (`dialSipEndpoint`) must accept the `link_to` payload. Recommend doing it after
  the live device test passes — change one variable at a time.

## 2. Telnyx Mobile Push Notifications (replaces backend-driven FCM wake at offer time)

- **Replaces:** the backend's own FCM delivery of the incoming-offer notification
  (Spec 009 RF-23 path + `device-token.service.ts` registration/retry).
- **How it works:** the mobile push credentials (FCM/APNs JSON) are uploaded to
  Telnyx; when an *inbound WebRTC invite is pending on a credential whose
  WebSocket is not connected*, Telnyx sends the wake notification itself and the
  SDK delivers the invite payload on wake.
- **Gains:** a vendor-owned wake path for the "app dead → call arrives" case with
  zero of our own push plumbing; the platform and notification sender share one
  timeline.
- **Costs / risks:**
  - It pushes only when an invite is already pending. The current design dials the
    device **after** the user consents, so there is no invite to push about when
    the app is dead — using Telnyx push forces dialing at *ring* time instead of
    at consent, inverting the consent model (decline must then cancel an
    already-placed device leg).
  - Uploads Firebase credentials to a third party; secret-placement guidance
    (§11.4 of `AGENTS.md`) leans the other way.
  - Loses our rich payload (`callControlId`, caller number), dedupe and the
    token-retry hardening in `device-token.service.ts`.
- **Swappable:** only with the dial-at-ring redesign. Keep as a narrow fallback if
  live testing shows our own FCM wake path is unreliable.

## 3. Device self-dial leg (replaces the backend-dialled device leg) — tried and reverted

- **Replaces:** the backend-dialled device leg (current Task 3 design).
- **How it worked:** the device fetched its credential, then placed its own
  `newCall` to a configured bridge destination and reported
  `call_control_id`/`ephemeralToken` to `POST /calls/:id/answer`; the backend
  bridged the caller leg into that leg.
- **Why it was reverted (2026-10-20):** the looped-back far leg repeatedly collided
  with the outbound leg's own call object inside the SDK (mirror-repair hacks,
  echo mute), the dial destination could never be settled against real Telnyx, and
  consent could not precede leg creation cleanly. The backend-dialled model keeps
  consent first, uses Telnyx's own "dial the credential SIP username" pattern, and
  removes all dial logic from the device.
- **Lesson recorded here:** do not revive without solving the SDK-side loopback
  collision; the current design supersedes it.
