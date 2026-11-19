package expo.modules.telecomcall

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.util.Log
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * JS-facing half of the self-managed system incoming-call feature (Spec 014).
 *
 * Registers a self-managed [PhoneAccount] and asks the Telecom framework to show
 * the system incoming-call screen via `addNewIncomingCall`. The platform callbacks
 * the user triggers (answer / reject / hangup) come back through
 * [TelecomCallBus] and are re-emitted to JS as `answered` / `declined` /
 * `disconnected`.
 *
 * The audio is not this module's job: the WebRTC leg is placed in JS on answer
 * (RF-4). This module only owns the ring/answer handshake.
 *
 * Imported on the JS side through `requireOptionalNativeModule('TelecomCall')`,
 * so its absence (Expo Go, Jest) is expected and never fatal — see
 * `apps/mobile/src/modules/telecom/telecom-call-port.ts`.
 */
class TelecomCallModule : Module(), TelecomCallBus.Listener {

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("TelecomCall")

    Events("answered", "declined", "disconnected")

    OnCreate {
      TelecomCallBus.register(this@TelecomCallModule)
    }

    OnDestroy {
      TelecomCallBus.unregister(this@TelecomCallModule)
    }

    // Capability check that drives the RF-11 fallback: true only when the
    // permission is granted and a self-managed PhoneAccount is registered.
    AsyncFunction("canPresentSystemCall") Coroutine { ->
      ensurePhoneAccount()
    }

    AsyncFunction("presentIncomingCall") Coroutine { callControlId: String, callerNumber: String, startedAtMs: Double, nameMatch: String?, callerIdentity: String?, deadlineAtMs: Double? ->
      presentIncomingCall(
        PendingIncomingOffer(
          callControlId = callControlId,
          callerNumber = callerNumber,
          startedAtMs = startedAtMs.toLong(),
          nameMatch = nameMatch,
          callerIdentity = callerIdentity,
          deadlineAtMs = deadlineAtMs?.toLong()
        )
      )
    }

    AsyncFunction("dismissIncomingCall") Coroutine { callControlId: String ->
      withContext(Dispatchers.Main) {
        // Spec 014 RF-19: the coordinator dismisses the surface on answer,
        // decline, voicemail and timeout. A foreground offer has no native
        // connection, so this is the only place its ring can be stopped.
        CallRinger.stop()
        TelecomConnectionService.dismissFromApp(callControlId)
        // A foreground offer promoted to a notification also has no connection to
        // tear down, and its notification must not outlive the offer.
        IncomingCallNotification.cancel(context)
      }
    }

    // The notification action starts the app with the offer in the launch
    // intent. The app consumes it exactly once: it either adopts the offer into
    // the overlay or (Answer action) answers it immediately.
    AsyncFunction("consumeLaunchOffer") Coroutine { ->
      withContext(Dispatchers.Main) {
        consumeLaunchOffer()
      }
    }

    AsyncFunction("answerIncomingCall") Coroutine { callControlId: String ->
      withContext(Dispatchers.Main) {
        TelecomConnectionService.answerFromApp(callControlId)
      }
    }

    // Spec 019 RF-19: the voicemail notification launches the app with the
    // message id. Consumed once, so a later cold start does not reopen a player
    // the user already left.
    AsyncFunction("consumeLaunchVoicemail") Coroutine { ->
      withContext(Dispatchers.Main) {
        consumeLaunchVoicemail()
      }
    }

    AsyncFunction("endCall") Coroutine { ->
      withContext(Dispatchers.Main) {
        TelecomConnectionService.endFromApp()
      }
    }
  }

  private suspend fun ensurePhoneAccount(): Boolean = withContext(Dispatchers.Main) {
    TelecomCallPresenter.ensurePhoneAccount(context)
  }

  private suspend fun presentIncomingCall(offer: PendingIncomingOffer): Boolean =
    withContext(Dispatchers.Main) {
      TelecomCallPresenter.present(context, offer)
    }

  /**
   * Reads and clears the offer carried by the notification's launch intent.
   * Falls back to the store the notification wrote, so a manual cold start
   * while the notification is live also adopts the call. Returns null when no
   * offer is pending.
   */
  private fun consumeLaunchOffer(): Bundle? {
    val intent = appContext.currentActivity?.intent
    val fromIntent = intent?.let { readLaunchOffer(it) }
    val autoAnswer = intent?.getBooleanExtra(
      IncomingCallNotification.EXTRA_AUTO_ANSWER,
      false
    ) ?: false

    if (intent != null) {
      intent.removeExtra(IncomingCallNotification.EXTRA_CALL_CONTROL_ID)
      intent.removeExtra(IncomingCallNotification.EXTRA_CALLER_NUMBER)
      intent.removeExtra(IncomingCallNotification.EXTRA_STARTED_AT_MS)
      intent.removeExtra(IncomingCallNotification.EXTRA_NAME_MATCH)
      intent.removeExtra(IncomingCallNotification.EXTRA_CALLER_IDENTITY)
      intent.removeExtra(IncomingCallNotification.EXTRA_DEADLINE_AT_MS)
      intent.removeExtra(IncomingCallNotification.EXTRA_DIRECT_RING)
      intent.removeExtra(IncomingCallNotification.EXTRA_AUTO_ANSWER)
    }

    val offer = fromIntent ?: PendingIncomingOfferStore.consume() ?: return null
    PendingIncomingOfferStore.clear()

    return Bundle().apply {
      putString("callControlId", offer.callControlId)
      putString("callerNumber", offer.callerNumber)
      putDouble("startedAtMs", offer.startedAtMs.toDouble())
      putBoolean("autoAnswer", autoAnswer)
      // Spec 018, Spec 016, Spec 021: the screening context follows the offer, so
      // the screen opened from the notification is the same one the realtime frame
      // would have drawn.
      offer.nameMatch?.let { putString("nameMatch", it) }
      offer.callerIdentity?.let { putString("callerIdentity", it) }
      offer.deadlineAtMs?.let { putDouble("deadlineAtMs", it.toDouble()) }
      // Spec 017 RF-17: a whitelisted call opens the plain offer, never the
      // screening surface with the assistant's phrase controls.
      putBoolean("directRing", offer.directRing)
    }
  }

  /** Reads and clears the voicemail id carried by the notification's launch intent. */
  private fun consumeLaunchVoicemail(): Int? {
    val intent = appContext.currentActivity?.intent ?: return null
    val voicemailId = intent.getIntExtra(VoicemailNotification.EXTRA_VOICEMAIL_ID, 0)
    intent.removeExtra(VoicemailNotification.EXTRA_VOICEMAIL_ID)
    return if (voicemailId > 0) voicemailId else null
  }

  private fun readLaunchOffer(intent: Intent): PendingIncomingOffer? {
    val callControlId = intent.getStringExtra(IncomingCallNotification.EXTRA_CALL_CONTROL_ID)
    val callerNumber = intent.getStringExtra(IncomingCallNotification.EXTRA_CALLER_NUMBER)
    if (callControlId.isNullOrBlank() || callerNumber.isNullOrBlank()) {
      return null
    }
    return PendingIncomingOffer(
      callControlId = callControlId,
      callerNumber = callerNumber,
      startedAtMs = intent.getLongExtra(IncomingCallNotification.EXTRA_STARTED_AT_MS, 0L),
      nameMatch = intent.getStringExtra(IncomingCallNotification.EXTRA_NAME_MATCH),
      callerIdentity = intent.getStringExtra(IncomingCallNotification.EXTRA_CALLER_IDENTITY),
      deadlineAtMs = intent
        .takeIf { it.hasExtra(IncomingCallNotification.EXTRA_DEADLINE_AT_MS) }
        ?.getLongExtra(IncomingCallNotification.EXTRA_DEADLINE_AT_MS, 0L),
      directRing = intent.getBooleanExtra(IncomingCallNotification.EXTRA_DIRECT_RING, false)
    )
  }

  override fun onAnswered(callControlId: String?) = emit(ANSWERED_EVENT, callControlId)

  override fun onDeclined(callControlId: String?) = emit(DECLINED_EVENT, callControlId)

  override fun onDisconnected(callControlId: String?) = emit(DISCONNECTED_EVENT, callControlId)

  private fun emit(name: String, callControlId: String?) {
    try {
      sendEvent(
        name,
        Bundle().apply { putString("callControlId", callControlId ?: "") }
      )
    } catch (error: Exception) {
      // The JS context is gone (module destroyed mid-call); dropping the event
      // is the only safe option and matches a missed notification.
      Log.w(TAG, "could not emit $name", error)
    }
  }

  private companion object {
    const val TAG = "TelecomCallModule"
    const val ANSWERED_EVENT = "answered"
    const val DECLINED_EVENT = "declined"
    const val DISCONNECTED_EVENT = "disconnected"
  }
}
