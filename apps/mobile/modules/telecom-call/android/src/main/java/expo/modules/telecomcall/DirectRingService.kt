package expo.modules.telecomcall

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log

/**
 * Spec 017 RF-2: keeps the process alive while a direct-ring call rings a
 * backgrounded or locked phone.
 *
 * ## Why a foreground service and not a plain task
 *
 * The ring itself is drawn natively, so it survives a dead JS runtime. What does
 * not survive is the registration the cloud's dial depends on: the headless FCM
 * task holds it, and an OEM battery manager is entitled to kill that task at any
 * moment. Killing it drops the SIP leg while the screen is still ringing, which
 * the user experiences as a call that cannot be answered. A foreground service
 * raises the process's oom priority and marks the work as user-visible, which is
 * exactly what it is.
 *
 * ## Why `shortService`
 *
 * The window is bounded by the 30-second ring plus margin, so Android's
 * `shortService` type describes it precisely: no type-specific permission, no
 * timeout paperwork, and the system stops it after a few minutes on its own. On
 * API < 34 the attribute is ignored.
 *
 * ## Why starting it from FCM is allowed
 *
 * Android 12+ forbids starting a foreground service from the background, with an
 * allowlist of exemptions that includes a high-priority FCM message. The direct
 * ring push is sent at high priority for exactly this reason, and it is handled
 * while the broadcast is still being processed.
 */
class DirectRingService : Service() {

  private val stopHandler = Handler(Looper.getMainLooper())
  private val stopAfterWindow = Runnable { stopSelf() }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    startForeground(NOTIFICATION_ID, buildNotification())

    // Safety net: the ring cannot outlive this window, so neither should the
    // service if the app never gets to stop it.
    stopHandler.removeCallbacks(stopAfterWindow)
    stopHandler.postDelayed(stopAfterWindow, RING_WINDOW_MS)

    return START_NOT_STICKY
  }

  override fun onDestroy() {
    stopHandler.removeCallbacks(stopAfterWindow)
    super.onDestroy()
  }

  private fun buildNotification(): Notification {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
    if (manager != null) {
      ensureChannel(manager)
    }

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }

    return builder
      .setSmallIcon(android.R.drawable.ic_menu_call)
      .setContentTitle("Llamada entrante")
      .setContentText("Conectando la llamada…")
      .setSubText("MoshiMoshi")
      .setCategory(Notification.CATEGORY_SERVICE)
      .setPriority(Notification.PRIORITY_LOW)
      .setOngoing(true)
      .setShowWhen(false)
      .build()
  }

  private fun ensureChannel(manager: NotificationManager) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return
    }
    if (manager.getNotificationChannel(CHANNEL_ID) != null) {
      return
    }

    // Low importance and silent: the incoming-call notification is the one that
    // rings. This one only keeps the process alive, and must never make a sound.
    val channel = NotificationChannel(
      CHANNEL_ID,
      "Llamadas en curso",
      NotificationManager.IMPORTANCE_LOW
    ).apply {
      description = "Mantiene la conexión mientras entra una llamada"
      setSound(null, null)
      enableVibration(false)
    }
    manager.createNotificationChannel(channel)
  }

  companion object {
    const val CHANNEL_ID = "direct_ring_in_progress"
    private const val NOTIFICATION_ID = 0x4D54
    private const val TAG = "DirectRingService"

    /** The 30-second ring plus margin for the settle webhook. */
    private const val RING_WINDOW_MS = 45_000L

    /** Starts the service, tolerating the platform restrictions if they refuse. */
    fun start(context: Context) {
      val appContext = context.applicationContext
      val intent = Intent(appContext, DirectRingService::class.java)
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          appContext.startForegroundService(intent)
        } else {
          appContext.startService(intent)
        }
      } catch (error: Exception) {
        // A refused start is not fatal: the ring still happens, only the process
        // gets the platform's normal treatment.
        Log.w(TAG, "could not start the ring service", error)
      }
    }

    /** Stops it once the ring ends, whichever way it ended. */
    fun stop(context: Context?) {
      val appContext = context?.applicationContext ?: return
      try {
        appContext.stopService(Intent(appContext, DirectRingService::class.java))
      } catch (error: Exception) {
        Log.w(TAG, "could not stop the ring service", error)
      }
    }
  }
}
