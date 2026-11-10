package expo.modules.telecomcall

import android.content.Context
import android.net.Uri
import android.telecom.Connection
import android.telecom.ConnectionRequest
import android.telecom.ConnectionService
import android.telecom.DisconnectCause
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.util.Log

/**
 * Self-managed [ConnectionService] (Spec 014 RF-1/RF-2).
 *
 * This is what makes an incoming screened call ring as a real **system** call,
 * answerable from the lock screen. It carries no audio of its own: the media is
 * the WebRTC leg the app places (RF-4), and this service owns only the ring,
 * answer and hangup handshake with the platform.
 *
 * AGENTS.md §11.11: this file is source under `modules/`, not the generated
 * `android/` project. It is autolinked as part of the local Expo Module.
 */
class TelecomConnectionService : ConnectionService() {

  companion object {
    const val EXTRA_CALL_CONTROL_ID = "expo.modules.telecomcall.CALL_CONTROL_ID"
    const val EXTRA_CALLER_NUMBER = "expo.modules.telecomcall.CALLER_NUMBER"

    private const val TAG = "TelecomCallService"

    /**
     * The connection currently ringing or active, if any.
     *
     * Held statically so [TelecomCallModule] can dismiss or end the call from JS
     * without holding a Service binding. `@Volatile` because the module and the
     * framework touch it from different threads; the framework serialises the
     * connection callbacks on the main thread.
     */
    @Volatile
    var currentConnection: IncomingCallConnection? = null
      private set

    /** Set by the Service so the companion can cancel the call notification. */
    @Volatile
    private var appContext: Context? = null

    /**
     * Dismisses a *ringing* call. Once the user answered, the app owns the live
     * WebRTC leg and a later hand-off must not tear the native call down; the
     * answer path is represented by [answered] on the connection.
     */
    fun dismissFromApp(callControlId: String?) {
      val connection = currentConnection ?: return
      if (callControlId != null && connection.callControlId != callControlId) {
        return
      }
      if (connection.answered) {
        return
      }
      connection.tearDown(DisconnectCause(DisconnectCause.CANCELED))
    }

    /** Answers the ringing call on behalf of the notification's Answer action. */
    fun answerFromApp(callControlId: String?) {
      val connection = currentConnection ?: return
      if (callControlId != null && connection.callControlId != callControlId) {
        return
      }
      connection.answerFromApp()
    }

    /** Rejects the ringing call from the notification's Decline action. */
    fun rejectFromApp(callControlId: String?): Boolean {
      val connection = currentConnection ?: return false
      if (callControlId != null && connection.callControlId != callControlId) {
        return false
      }
      connection.rejectFromApp()
      return true
    }

    /** Ends an already-active call. */
    fun endFromApp() {
      currentConnection?.tearDown(DisconnectCause(DisconnectCause.LOCAL))
    }

    internal fun cancelNotification() {
      IncomingCallNotification.cancel(appContext)
    }
  }

  override fun onCreate() {
    super.onCreate()
    appContext = applicationContext
  }

  override fun onCreateIncomingConnection(
    connectionManagerPhoneAccount: PhoneAccountHandle?,
    request: ConnectionRequest?
  ): Connection {
    val extras = request?.extras
    val callControlId = extras?.getString(EXTRA_CALL_CONTROL_ID)
    val callerNumber = extras?.getString(EXTRA_CALLER_NUMBER)

    val connection = IncomingCallConnection(callControlId, callerNumber)
    currentConnection = connection
    return connection
  }

  override fun onCreateIncomingConnectionFailed(
    connectionManagerPhoneAccount: PhoneAccountHandle?,
    request: ConnectionRequest?
  ) {
    // The platform refused the call (quota, disabled account). Surface it as a
    // disconnect so the JS side can stop waiting; nothing to show.
    Log.w(TAG, "onCreateIncomingConnectionFailed")
    CallRinger.stop()
    currentConnection = null
    PendingIncomingOfferStore.clear()
    cancelNotification()
    TelecomCallBus.disconnected(request?.extras?.getString(EXTRA_CALL_CONTROL_ID))
  }

  /**
   * One ringing/active call. Self-managed, so the platform shows the system
   * incoming-call UI and routes the user's answer/reject here.
   */
  class IncomingCallConnection(
    val callControlId: String?,
    private val callerNumber: String?
  ) : Connection() {

    /** True after the user (or the app on their behalf) answered. */
    @Volatile
    var answered: Boolean = false
      private set

    init {
      // Self-managed: the app owns the audio and the platform must not try to
      // route it through the cellular modem.
      setConnectionProperties(Connection.PROPERTY_SELF_MANAGED)
      setConnectionCapabilities(
        Connection.CAPABILITY_HOLD or Connection.CAPABILITY_MUTE
      )
      setAudioModeIsVoip(true)
      val address = callerNumber?.let { Uri.fromParts(PhoneAccountSchemes.TEL, it, null) }
      if (address != null) {
        setAddress(address, TelecomManager.PRESENTATION_ALLOWED)
      }
      setCallerDisplayName(callerNumber ?: "", TelecomManager.PRESENTATION_ALLOWED)
      setInitializing()
      setRinging()
    }

    override fun onAnswer(videoState: Int) {
      markAnswered()
    }

    /** Answer from the notification action, bypassing the absent system UI. */
    fun answerFromApp() {
      markAnswered()
    }

    private fun markAnswered() {
      if (answered) {
        return
      }
      answered = true
      // Spec 014 RF-19: the ring belongs to the offer, not to the call.
      CallRinger.stop()
      setActive()
      TelecomConnectionService.cancelNotification()
      TelecomCallBus.answered(callControlId)
    }

    override fun onReject() {
      // The user declined on the system UI (Spec 014 RF-7).
      CallRinger.stop()
      TelecomCallBus.declined(callControlId)
      tearDown(DisconnectCause(DisconnectCause.REJECTED))
    }

    /** Decline from the notification action. */
    fun rejectFromApp() {
      onReject()
    }

    override fun onDisconnect() {
      // The platform tore the call down (e.g. the user hung up from the system
      // UI, or the Service is being stopped). Never overrides an event already
      // emitted above, because those call tearDown() which clears the reference.
      TelecomCallBus.disconnected(callControlId)
      tearDown(DisconnectCause(DisconnectCause.LOCAL))
    }

    /** Ends this connection and clears the static reference, exactly once. */
    fun tearDown(cause: DisconnectCause) {
      if (currentConnection === this) {
        currentConnection = null
      }
      // Spec 014 RF-19: however the offer ends, the ring ends with it.
      CallRinger.stop()
      // The offer is dead once the native call is gone; a later app launch must
      // not adopt it. The notification goes with it.
      PendingIncomingOfferStore.clear()
      TelecomConnectionService.cancelNotification()
      setDisconnected(cause)
      destroy()
    }
  }
}

/** Android's `PhoneAccount.SCHEME_TEL`, repeated here to avoid importing the whole class. */
private object PhoneAccountSchemes {
  const val TEL = "tel"
}
