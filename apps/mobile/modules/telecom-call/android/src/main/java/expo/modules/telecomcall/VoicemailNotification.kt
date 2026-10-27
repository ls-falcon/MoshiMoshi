package expo.modules.telecomcall

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.util.Log

/**
 * Spec 019 RF-19: the "you have a message" surface for a stored voicemail.
 *
 * A data-only FCM message shows nothing by itself, and the mailbox push is
 * data-only because it carries the id and the excerpt the app needs. This object
 * posts the visible notification from the background receiver, so the message is
 * announced even when the JS runtime is not running.
 *
 * Tapping it launches the app with [EXTRA_VOICEMAIL_ID], which the JS reads once
 * through `consumeLaunchVoicemail` and uses to open that message's player. It is
 * a normal notification, not a call: no full-screen intent, no ringing channel,
 * and one entry per message rather than one shared id, so several messages pile
 * up instead of replacing each other.
 */
object VoicemailNotification {
  const val CHANNEL_ID = "voicemail_messages"
  const val EXTRA_VOICEMAIL_ID = "expo.modules.telecomcall.NOTIFICATION_VOICEMAIL_ID"

  private const val TAG = "VoicemailNotification"
  private const val NOTIFICATION_ID_BASE = 0x5650
  private const val BODY_REQUEST_CODE_BASE = 4200

  fun show(context: Context, voicemailId: Int, callerNumber: String, excerpt: String) {
    val appContext = context.applicationContext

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
    launch.putExtra(EXTRA_VOICEMAIL_ID, voicemailId)

    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val body = PendingIntent.getActivity(
      appContext,
      BODY_REQUEST_CODE_BASE + voicemailId,
      launch,
      flags
    )

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(appContext, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(appContext)
    }

    builder
      .setSmallIcon(android.R.drawable.ic_dialog_email)
      .setContentTitle("Nuevo mensaje de voz")
      .setContentText(if (callerNumber.isBlank()) excerpt else "$callerNumber: $excerpt")
      .setSubText("MoshiMoshi")
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setPriority(Notification.PRIORITY_DEFAULT)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setAutoCancel(true)
      .setShowWhen(true)
      .setContentIntent(body)

    val manager = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
    if (manager == null) {
      Log.w(TAG, "no NotificationManager")
      return
    }
    ensureChannel(manager)
    manager.notify(NOTIFICATION_ID_BASE + voicemailId, builder.build())
  }

  private fun ensureChannel(manager: NotificationManager) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return
    }
    if (manager.getNotificationChannel(CHANNEL_ID) != null) {
      return
    }

    val channel = NotificationChannel(
      CHANNEL_ID,
      "Mensajes de voz",
      NotificationManager.IMPORTANCE_DEFAULT
    ).apply {
      description = "Mensajes de voz transcritos de MoshiMoshi"
      setSound(
        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_NOTIFICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build()
      )
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    }
    manager.createNotificationChannel(channel)
  }
}
