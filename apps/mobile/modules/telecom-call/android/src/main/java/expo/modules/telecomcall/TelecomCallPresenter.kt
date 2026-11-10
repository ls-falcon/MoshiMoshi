package expo.modules.telecomcall

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.util.Log

/**
 * Spec 014/018: the app-owned incoming-call presentation.
 *
 * Extracted from [TelecomCallModule] so the native FCM service can present the
 * same call when the JS runtime is not available. The module and the service
 * share every guard — permission, foreground check, one-call-at-a-time — so the
 * two paths cannot double-present a call.
 */
object TelecomCallPresenter {
  private const val TAG = "TelecomCallPresenter"
  private const val ACCOUNT_ID = "moshimoshi_self_managed_call"
  private const val ACCOUNT_LABEL = "MoshiMoshi"

  /** Registration is idempotent; this is the once-only guard for it. */
  @Volatile
  private var observingLifecycle = false

  /**
   * Presents the system call and its notification. Safe to call from any
   * thread; Telecom commands are posted to the main looper when needed.
   */
  fun present(context: Context, offer: PendingIncomingOffer): Boolean {
    if (offer.callControlId.isBlank() || offer.callerNumber.isBlank()) {
      return false
    }

    if (Looper.myLooper() != Looper.getMainLooper()) {
      Handler(Looper.getMainLooper()).post {
        presentOnMain(context.applicationContext, offer)
      }
      return true
    }

    return presentOnMain(context.applicationContext, offer)
  }

  private fun presentOnMain(context: Context, offer: PendingIncomingOffer): Boolean {
    val callControlId = offer.callControlId
    val callerNumber = offer.callerNumber
    val startedAtMs = offer.startedAtMs

    // Spec 014 RF-19: the call rings from the moment it is offered, whichever
    // surface presents it. The foreground overlay posts no notification, so the
    // ring cannot be left to a notification channel — that is exactly the case
    // that used to be silent.
    CallRinger.start(context)

    // Foreground: the app's own overlay is the surface. Do not create a Telecom
    // call or a notification, so the call cannot be presented twice.
    if (isAppForeground(context)) {
      Log.d(TAG, "app is foreground; the JS overlay owns this call")
      // Spec 014 RF-19: the overlay posts nothing, so remember the offer and watch
      // for the app leaving the foreground; a backgrounded ring must still be
      // answerable from the notification shade.
      PendingIncomingOfferStore.set(offer)
      ensureLifecycleObserver(context)
      return false
    }

    if (!ensurePhoneAccount(context)) {
      Log.w(TAG, "phone account unavailable")
      return false
    }

    // One surface per call: refuse a second incoming call while one is ringing
    // or active (Spec 014 RF-12/RF-13).
    if (TelecomConnectionService.currentConnection != null) {
      Log.d(TAG, "a call is already ringing or active")
      return false
    }

    val manager = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
    if (manager == null) {
      Log.w(TAG, "no TelecomManager")
      return false
    }

    val extras = Bundle().apply {
      putParcelable(
        TelecomManager.EXTRA_INCOMING_CALL_ADDRESS,
        Uri.fromParts(PhoneAccount.SCHEME_TEL, callerNumber, null)
      )
      putString(TelecomConnectionService.EXTRA_CALL_CONTROL_ID, callControlId)
      putString(TelecomConnectionService.EXTRA_CALLER_NUMBER, callerNumber)
      putLong("expo.modules.telecomcall.STARTED_AT_MS", startedAtMs)
    }

    return try {
      manager.addNewIncomingCall(phoneAccountHandle(context), extras)
      IncomingCallNotification.show(context, offer)
      true
    } catch (error: Exception) {
      Log.w(TAG, "addNewIncomingCall failed", error)
      false
    }
  }

  /** Registers the self-managed PhoneAccount. Idempotent. */
  fun ensurePhoneAccount(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return false
    }

    if (context.checkSelfPermission(Manifest.permission.MANAGE_OWN_CALLS) !=
      PackageManager.PERMISSION_GRANTED
    ) {
      return false
    }

    val manager = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
      ?: return false

    return try {
      manager.registerPhoneAccount(buildPhoneAccount(phoneAccountHandle(context)))
      true
    } catch (error: Exception) {
      Log.w(TAG, "registerPhoneAccount failed", error)
      false
    }
  }

  /**
   * True only while the app has a visible, focused activity. Importance is
   * deliberately not used: a process running an FCM callback can briefly report
   * a foreground importance without any UI.
   */
  private fun isAppForeground(context: Context): Boolean {
    val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      ?: return false
    val processes = manager.runningAppProcesses ?: return false
    val processName = context.packageName
    return processes.any {
      it.processName == processName &&
        it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    }
  }

  /**
   * Posts the standing offer as a notification once the user leaves the app.
   *
   * The foreground overlay has no notification of its own, so backgrounding
   * mid-ring used to leave the call answerable by nothing. The offer is already
   * stored, and this is the same notification the background path posts — with the
   * Answer action, the Decline action and the full-screen intent for a locked
   * screen.
   */
  private fun promotePendingOfferOnBackground(context: Context) {
    val offer = PendingIncomingOfferStore.peek() ?: return
    if (IncomingCallNotification.isPosted()) {
      return
    }
    // A presented system call already owns a surface and a notification.
    if (TelecomConnectionService.currentConnection != null) {
      return
    }

    Log.d(TAG, "app left the foreground while an offer rang; posting the notification")
    IncomingCallNotification.show(context, offer)
  }

  /** Registers the activity lifecycle once, so leaving the app can be observed. */
  private fun ensureLifecycleObserver(context: Context) {
    if (observingLifecycle) {
      return
    }
    val application = context.applicationContext as? Application ?: return
    observingLifecycle = true

    application.registerActivityLifecycleCallbacks(
      object : Application.ActivityLifecycleCallbacks {
        override fun onActivityStopped(activity: Activity) {
          // A rotation or a theme change is not "the user left".
          if (activity.isChangingConfigurations) {
            return
          }
          promotePendingOfferOnBackground(activity.applicationContext)
        }

        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
        override fun onActivityStarted(activity: Activity) = Unit
        override fun onActivityResumed(activity: Activity) = Unit
        override fun onActivityPaused(activity: Activity) = Unit
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
        override fun onActivityDestroyed(activity: Activity) = Unit
      }
    )
  }

  private fun phoneAccountHandle(context: Context): PhoneAccountHandle =
    PhoneAccountHandle(
      ComponentName(context, TelecomConnectionService::class.java),
      ACCOUNT_ID
    )

  private fun buildPhoneAccount(handle: PhoneAccountHandle): PhoneAccount =
    PhoneAccount.builder(handle, ACCOUNT_LABEL)
      .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
      .addSupportedUriScheme(PhoneAccount.SCHEME_TEL)
      .build()
}
