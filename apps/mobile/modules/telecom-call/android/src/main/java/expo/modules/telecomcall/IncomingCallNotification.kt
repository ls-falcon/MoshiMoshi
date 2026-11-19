package expo.modules.telecomcall

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.util.Log

/**
 * The app-owned incoming-call surface (Spec 014 RF-1/RF-2/RF-11).
 *
 * A self-managed Telecom call is the right primitive for the ring and the
 * answer handshake, but the platform is not obliged to draw a UI for it. The
 * Samsung InCallUI explicitly refuses to bind to a self-managed call
 * (`supportsSelfMg?false`), so the screen would ring with no way to answer.
 * The app must therefore post its own high-priority call notification with a
 * full-screen intent, and offer Answer/Decline actions.
 *
 * The notification carries the same offer the FCM handler received. Tapping
 * the body opens the in-app overlay; tapping Answer opens the app with
 * `EXTRA_AUTO_ANSWER`, which makes the app answer the native connection and
 * start the WebRTC leg. [PendingIncomingOfferStore] keeps the offer for the
 * window between the notification and the app reading it; it is cleared when
 * the native connection ends so a dead offer can never be adopted.
 *
 * The channel is silent: [CallRinger] owns the sound and the vibration, in the
 * foreground too, and a channel sound is a one-shot that cannot loop.
 */
object IncomingCallNotification {
  const val CHANNEL_ID = "incoming_screened_calls_v2"
  const val NOTIFICATION_ID = 0x4D53

  /**
   * The channel the first builds created with a ringtone.
   *
   * Android freezes a channel's sound once it is created, so that channel can
   * never ring again on a phone that has it — which is what made every later call
   * silent. It is deleted when the new one is created.
   */
  private const val LEGACY_CHANNEL_ID = "incoming_screened_calls"

  const val EXTRA_CALL_CONTROL_ID = "expo.modules.telecomcall.NOTIFICATION_CALL_CONTROL_ID"
  const val EXTRA_CALLER_NUMBER = "expo.modules.telecomcall.NOTIFICATION_CALLER_NUMBER"
  const val EXTRA_STARTED_AT_MS = "expo.modules.telecomcall.NOTIFICATION_STARTED_AT_MS"
  const val EXTRA_NAME_MATCH = "expo.modules.telecomcall.NOTIFICATION_NAME_MATCH"
  const val EXTRA_CALLER_IDENTITY = "expo.modules.telecomcall.NOTIFICATION_CALLER_IDENTITY"
  const val EXTRA_DEADLINE_AT_MS = "expo.modules.telecomcall.NOTIFICATION_DEADLINE_AT_MS"
  const val EXTRA_DIRECT_RING = "expo.modules.telecomcall.NOTIFICATION_DIRECT_RING"
  const val EXTRA_AUTO_ANSWER = "expo.modules.telecomcall.NOTIFICATION_AUTO_ANSWER"
  const val ACTION_DECLINE = "expo.modules.telecomcall.ACTION_DECLINE"

  private const val TAG = "IncomingCallNotification"
  private const val BODY_REQUEST_CODE = 4101
  private const val ANSWER_REQUEST_CODE = 4102
  private const val DECLINE_REQUEST_CODE = 4103

  /**
   * True while this offer's notification is on screen.
   *
   * The foreground overlay promotes its offer to a notification when the app goes
   * to the background; this flag is what keeps a pause/resume/pause cycle from
   * posting it twice.
   */
  @Volatile
  private var posted = false

  /** Whether a notification is currently standing for the live offer. */
  fun isPosted(): Boolean = posted

  /** Long enough to outlive the 15 s offer plus its 5 s no-answer grace. */
  private const val TIMEOUT_MS = 30_000L

  fun show(context: Context, offer: PendingIncomingOffer) {
    val appContext = context.applicationContext
    PendingIncomingOfferStore.set(offer)

    val launch = appContext.packageManager.getLaunchIntentForPackage(appContext.packageName)
    if (launch == null) {
      Log.w(TAG, "no launch intent for ${appContext.packageName}")
      return
    }
    launch.addFlags(
      Intent.FLAG_ACTIVITY_NEW_TASK or
        Intent.FLAG_ACTIVITY_CLEAR_TOP or
        Intent.FLAG_ACTIVITY_SINGLE_TOP
    )
    launch.putExtra(EXTRA_CALL_CONTROL_ID, offer.callControlId)
    launch.putExtra(EXTRA_CALLER_NUMBER, offer.callerNumber)
    launch.putExtra(EXTRA_STARTED_AT_MS, offer.startedAtMs)
    launch.putExtra(EXTRA_AUTO_ANSWER, false)
    // Spec 018, Spec 016, Spec 021: the screening context travels with the intent,
    // so an app launched from this notification renders the name result, the caller
    // identity and the real deadline instead of a bare offer.
    launch.putExtra(EXTRA_NAME_MATCH, offer.nameMatch)
    launch.putExtra(EXTRA_CALLER_IDENTITY, offer.callerIdentity)
    offer.deadlineAtMs?.let { launch.putExtra(EXTRA_DEADLINE_AT_MS, it) }
    // Spec 017 RF-17: a whitelisted call has no assistant in it, so the surface it
    // opens must be the plain incoming-call one, without the phrase controls.
    launch.putExtra(EXTRA_DIRECT_RING, offer.directRing)

    val answerIntent = Intent(launch).putExtra(EXTRA_AUTO_ANSWER, true)

    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val body = PendingIntent.getActivity(appContext, BODY_REQUEST_CODE, launch, flags)
    val answer = PendingIntent.getActivity(appContext, ANSWER_REQUEST_CODE, answerIntent, flags)
    val decline = PendingIntent.getBroadcast(
      appContext,
      DECLINE_REQUEST_CODE,
      Intent(appContext, IncomingCallActionReceiver::class.java)
        .setAction(ACTION_DECLINE)
        .putExtra(EXTRA_CALL_CONTROL_ID, offer.callControlId),
      flags
    )

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(appContext, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(appContext)
    }

    builder
      .setSmallIcon(android.R.drawable.ic_menu_call)
      .setContentTitle("Llamada entrante")
      .setContentText(offer.callerNumber)
      .setSubText("MoshiMoshi")
      .setCategory(Notification.CATEGORY_CALL)
      .setPriority(Notification.PRIORITY_MAX)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setAutoCancel(false)
      .setShowWhen(true)
      .setWhen(offer.startedAtMs)
      .setContentIntent(body)
      .setFullScreenIntent(body, true)
      .setTimeoutAfter(TIMEOUT_MS)
      .addAction(
        Notification.Action.Builder(
          Icon.createWithResource(appContext, android.R.drawable.ic_menu_call),
          "Responder",
          answer
        ).build()
      )
      .addAction(
        Notification.Action.Builder(
          Icon.createWithResource(appContext, android.R.drawable.ic_menu_close_clear_cancel),
          "Rechazar",
          decline
        ).build()
      )

    val manager = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
    if (manager == null) {
      Log.w(TAG, "no NotificationManager")
      return
    }
    ensureChannel(manager)
    manager.notify(NOTIFICATION_ID, builder.build())
    posted = true
  }

  fun cancel(context: Context?) {
    val appContext = context?.applicationContext ?: return
    // Spec 014 RF-19: dismissing the notification is one of the ways the offer
    // ends, so the ring must end with it. Clearing the flag lets the next offer
    // post again.
    posted = false
    CallRinger.stop()
    val manager = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
    manager?.cancel(NOTIFICATION_ID)
    // Spec 017 RF-2: the ring is over, so the process no longer needs holding.
    DirectRingService.stop(appContext)
  }

  /**
   * Creates the call channel, silent on purpose.
   *
   * [CallRinger] owns the sound and the vibration, because a channel sound plays
   * once and cannot follow the ringer mode. Keeping the channel silent also means
   * a phone that already muted the old channel cannot mute the ring: the channel
   * is irrelevant to it now.
   */
  private fun ensureChannel(manager: NotificationManager) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return
    }
    if (manager.getNotificationChannel(CHANNEL_ID) != null) {
      return
    }

    manager.deleteNotificationChannel(LEGACY_CHANNEL_ID)

    val channel = NotificationChannel(
      CHANNEL_ID,
      "Llamadas entrantes",
      NotificationManager.IMPORTANCE_HIGH
    ).apply {
      description = "Llamadas entrantes de MoshiMoshi"
      setSound(null, null)
      enableVibration(false)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    manager.createNotificationChannel(channel)
  }
}

/** The offer the notification was posted for, consumed by the app on launch. */
data class PendingIncomingOffer(
  val callControlId: String,
  val callerNumber: String,
  val startedAtMs: Long,
  /** Spec 018: the assistant's name comparison, `MATCH`/`MISMATCH`/`UNKNOWN`. */
  val nameMatch: String? = null,
  /** Spec 016: the caller identity as JSON, because a Bundle carries primitives. */
  val callerIdentity: String? = null,
  /** Spec 009 RF-8: the instant the offer expires, so the device timer is exact. */
  val deadlineAtMs: Long? = null,
  /**
   * Spec 017 RF-17: this is a whitelisted call, not a screening. The surface it
   * opens must not offer the assistant's voice, because no assistant is in it.
   */
  val directRing: Boolean = false
)

object PendingIncomingOfferStore {
  @Volatile
  private var offer: PendingIncomingOffer? = null

  fun set(next: PendingIncomingOffer) {
    offer = next
  }

  fun peek(): PendingIncomingOffer? = offer

  fun consume(): PendingIncomingOffer? {
    val current = offer
    offer = null
    return current
  }

  fun clear() {
    offer = null
  }
}

/**
 * Declines a ringing offer from the notification action without bringing the
 * app to the foreground. The rendering app (if any) receives the bus event and
 * clears its overlay; a headless process simply ends the native call, and the
 * backend settles the offer as declined/missed on its own deadline.
 */
class IncomingCallActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != IncomingCallNotification.ACTION_DECLINE) {
      return
    }
    val callControlId = intent.getStringExtra(IncomingCallNotification.EXTRA_CALL_CONTROL_ID)
    val handled = TelecomConnectionService.rejectFromApp(callControlId)
    if (!handled) {
      // No native connection: this notification stands for a foreground offer the
      // user promoted by leaving the app. The JS overlay owns the decline, so tell
      // it instead of letting the offer run to its deadline.
      TelecomCallBus.declined(callControlId)
    }
    IncomingCallNotification.cancel(context)
  }
}
