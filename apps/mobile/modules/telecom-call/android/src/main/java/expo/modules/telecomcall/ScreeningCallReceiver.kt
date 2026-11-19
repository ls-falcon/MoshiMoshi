package expo.modules.telecomcall

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Spec 018/014: the native background path for a screened call.
 *
 * React Native Firebase delivers FCM messages through the
 * `com.google.android.c2dm.intent.RECEIVE` broadcast and then starts a headless
 * JS task. That JS task is what presents the call today, but it cannot run when
 * the process is dead or killed by an OEM battery manager. This receiver runs in
 * the app process regardless of the JS runtime and presents the call directly in
 * Kotlin.
 *
 * Spec 019 adds the second data-only message the backend sends: a stored
 * voicemail. It is announced here for the same reason — a data-only message shows
 * nothing on its own, and the app may not be running to draw it.
 *
 * Spec 017 adds a third: `direct_call_ringing`, the wake-up that precedes the
 * cloud dialling a whitelisted call. It is presented exactly like a takeover, and
 * for the same reason — the ring must not wait for JS. What JS does in that case is
 * register the SIP identity, not draw the screen.
 *
 * It deliberately does **not** replace the React Native Firebase messaging
 * service: that service owns token rotation and the JS `onMessage` path, and
 * replacing it would stop `onTokenRefresh` from reaching the app. Both paths
 * share [TelecomCallPresenter]'s guards, so a message that reaches both presents
 * one call, not two.
 */
class ScreeningCallReceiver : BroadcastReceiver() {

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != ACTION_RECEIVE) {
      return
    }

    // Mirror React Native Firebase's routing guards: the broadcast also carries
    // control messages (deleted_messages, send_event, …) that are not calls.
    val messageType = intent.getStringExtra("message_type")
    if (messageType != null && messageType != "gcm") {
      return
    }
    if (intent.getStringExtra("google.message_id") == null) {
      return
    }

    val extras = intent.extras ?: return
    when (extras.getString("type")) {
      "active_call_takeover" -> presentCall(context, extras)
      // Spec 017 RF-2: the direct-ring push also holds the process for the ring, so
      // the SIP registration the headless task establishes is not reclaimed while
      // the device is still ringing.
      "direct_call_ringing" -> presentDirectCall(context, extras)
      "voicemail_ready" -> presentVoicemail(context, extras)
      else -> return
    }
  }

  private fun presentCall(context: Context, extras: android.os.Bundle) {
    val offer = readOffer(extras, directRing = false) ?: run {
      Log.w(TAG, "takeover push without ids; ignored")
      return
    }

    Log.i(TAG, "native takeover push for ${offer.callControlId}")
    TelecomCallPresenter.present(context.applicationContext, offer)
  }

  private fun presentDirectCall(context: Context, extras: android.os.Bundle) {
    val offer = readOffer(extras, directRing = true) ?: run {
      Log.w(TAG, "direct-ring push without ids; ignored")
      return
    }

    // Spec 017 RF-2: hold the process for the ring before drawing it, so the SIP
    // registration the headless task establishes is not reclaimed mid-ring.
    DirectRingService.start(context)
    Log.i(TAG, "native direct-ring push for ${offer.callControlId}")
    TelecomCallPresenter.present(context.applicationContext, offer)
  }

  /**
   * Reads the offer out of the FCM data map.
   *
   * Every value is a string because FCM data has no types (Spec 009 RF-10). The
   * screening context — name result, identity, deadline — is carried too, so an
   * app that adopts this offer shows the same screen it would have shown from the
   * realtime frame.
   */
  private fun readOffer(
    extras: android.os.Bundle,
    directRing: Boolean
  ): PendingIncomingOffer? {
    val callControlId = extras.getString("callControlId").orEmpty()
    val callerNumber = extras.getString("callerNumber").orEmpty()
    if (callControlId.isBlank() || callerNumber.isBlank()) {
      return null
    }

    return PendingIncomingOffer(
      callControlId = callControlId,
      callerNumber = callerNumber,
      startedAtMs = extras.getString("startedAtMs")?.toLongOrNull()
        ?: System.currentTimeMillis(),
      nameMatch = extras.getString("nameMatch"),
      callerIdentity = extras.getString("callerIdentity"),
      deadlineAtMs = extras.getString("deadlineAt")?.toLongOrNull(),
      directRing = directRing
    )
  }

  private fun presentVoicemail(context: Context, extras: android.os.Bundle) {
    val voicemailId = extras.getString("voicemailId")?.toIntOrNull()
    if (voicemailId == null || voicemailId <= 0) {
      Log.w(TAG, "voicemail push without a usable id; ignored")
      return
    }

    Log.i(TAG, "native voicemail push for $voicemailId")
    VoicemailNotification.show(
      context.applicationContext,
      voicemailId,
      extras.getString("callerNumber").orEmpty(),
      extras.getString("excerpt").orEmpty()
    )
  }

  private companion object {
    const val TAG = "ScreeningCallReceiver"
    const val ACTION_RECEIVE = "com.google.android.c2dm.intent.RECEIVE"
  }
}
