package expo.modules.telecomcall

import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.VibrationAttributes
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.util.Log

/**
 * The ring and the vibration of an incoming call, owned by the app.
 *
 * ## Why not the notification channel
 *
 * A notification channel's sound is played **once** per post and its settings are
 * immutable after creation, so it cannot ring for thirty seconds and it cannot be
 * repaired once a build — or the user — has muted it. That is why a call used to
 * be silent after the first version of the channel, and why the foreground path,
 * which posts no notification at all, was always silent.
 *
 * ## Why not Telecom
 *
 * The connection is self-managed, so the platform does not play a ringtone for it;
 * that is the app's job. [IncomingCallNotification] still exists to draw the
 * full-screen surface, but it is now silent on purpose: this object owns both the
 * sound and the vibration, in every path.
 *
 * ## Following the phone, not overriding it
 *
 * A real call rings in `NORMAL`, buzzes in `VIBRATE`, and stays quiet in
 * `SILENT`; Do Not Disturb silences everything except what the user allowed. The
 * same rules apply here, from [AudioManager.getRingerMode] and the interruption
 * filter. Ringing through DND would need notification-policy access, which this
 * app deliberately does not request.
 *
 * The ring is capped at [MAX_RING_MS] so a leaked start can never ring forever.
 */
object CallRinger {
  private const val TAG = "CallRinger"

  /** Longer than the offer and the direct-ring window, so nothing is cut early. */
  const val MAX_RING_MS = 30_000L

  /** Wait, buzz, pause. Repeats from the beginning. */
  private val VIBRATION_PATTERN = longArrayOf(0, 1_000, 1_000)

  /** How often the ringtone is re-armed if the system stopped it early. */
  private const val RING_RECHECK_MS = 2_000L

  private val handler = Handler(Looper.getMainLooper())
  private val stopAfterCap = Runnable { stop() }

  /**
   * Keeps the ring going.
   *
   * `Ringtone` has no completion callback (that is `MediaPlayer`), and `isLooping`
   * only exists from API 28. Re-arming a tone that stopped covers 24–27 and also
   * papers over a tone the system cut short.
   */
  private val keepRinging = object : Runnable {
    override fun run() {
      val tone = ringtone
      if (!ringing || tone == null) {
        return
      }
      try {
        if (!tone.isPlaying) {
          tone.play()
        }
      } catch (error: Exception) {
        Log.w(TAG, "could not restart the ringtone", error)
      }
      handler.postDelayed(this, RING_RECHECK_MS)
    }
  }

  private var ringtone: Ringtone? = null
  private var vibrator: Vibrator? = null

  /** True while sound or vibration is running; guards the loop restart. */
  @Volatile
  private var ringing = false

  /**
   * Starts the ring, replacing any ring already in progress.
   *
   * Safe to call from the main thread, which is where Telecom and the module post
   * their work. Every early return is a deliberate silence, never a failure.
   */
  @Synchronized
  fun start(context: Context) {
    stop()

    val appContext = context.applicationContext
    val audio = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    val mode = audio?.ringerMode ?: AudioManager.RINGER_MODE_NORMAL

    if (isSilencedByPolicy(appContext)) {
      Log.d(TAG, "ring suppressed by Do Not Disturb")
      return
    }
    if (mode == AudioManager.RINGER_MODE_SILENT) {
      Log.d(TAG, "ring suppressed by the silent ringer mode")
      return
    }

    ringing = true
    handler.postDelayed(stopAfterCap, MAX_RING_MS)

    if (mode == AudioManager.RINGER_MODE_NORMAL) {
      playRingtone(appContext)
    }
    if (shouldVibrate(appContext, mode)) {
      startVibration(appContext)
    }
  }

  /** Stops sound and vibration. Idempotent, and safe when nothing is ringing. */
  @Synchronized
  fun stop() {
    ringing = false
    handler.removeCallbacks(stopAfterCap)
    handler.removeCallbacks(keepRinging)

    ringtone?.let { tone ->
      try {
        if (tone.isPlaying) {
          tone.stop()
        }
      } catch (error: Exception) {
        Log.w(TAG, "could not stop the ringtone", error)
      }
    }
    ringtone = null

    try {
      vibrator?.cancel()
    } catch (error: Exception) {
      Log.w(TAG, "could not stop the vibration", error)
    }
    vibrator = null
  }

  private fun playRingtone(context: Context) {
    val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE) ?: return
    val tone = try {
      RingtoneManager.getRingtone(context, uri)
    } catch (error: Exception) {
      Log.w(TAG, "no ringtone available", error)
      return
    } ?: return

    val attributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()

    try {
      tone.audioAttributes = attributes
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        // One call, one continuous ring; the re-check below is the safety net.
        tone.isLooping = true
      }
      tone.play()
      ringtone = tone
      handler.removeCallbacks(keepRinging)
      handler.postDelayed(keepRinging, RING_RECHECK_MS)
    } catch (error: Exception) {
      Log.w(TAG, "could not start the ringtone", error)
    }
  }

  /**
   * Mirrors the phone's own call behaviour: buzz when it would ring, and buzz in
   * vibrate mode. The "vibrate when ringing" system setting is honoured in normal
   * mode, and the audio attributes make the vibration follow DND.
   */
  @Suppress("DEPRECATION")
  private fun shouldVibrate(context: Context, mode: Int): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return true
    }
    if (mode == AudioManager.RINGER_MODE_VIBRATE) {
      return true
    }
    return try {
      Settings.System.getInt(
        context.contentResolver,
        Settings.System.VIBRATE_WHEN_RINGING,
        1
      ) == 1
    } catch (error: Exception) {
      true
    }
  }

  private fun startVibration(context: Context) {
    val device = vibratorFor(context) ?: return
    if (!device.hasVibrator()) {
      return
    }

    val attributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()

    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val effect = VibrationEffect.createWaveform(VIBRATION_PATTERN, 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          val attributesForApi33 = VibrationAttributes.Builder()
            .setUsage(VibrationAttributes.USAGE_RINGTONE)
            .build()
          device.vibrate(effect, attributesForApi33)
        } else {
          vibrateWithAttributes(device, effect, attributes)
        }
      } else {
        vibrateLegacy(device)
      }
      vibrator = device
    } catch (error: Exception) {
      Log.w(TAG, "could not start the vibration", error)
    }
  }

  /** Pre-API-26 vibration, repeating from index 0. */
  @Suppress("DEPRECATION")
  private fun vibrateLegacy(device: Vibrator) {
    device.vibrate(VIBRATION_PATTERN, 0)
  }

  /**
   * API 26–32 vibration.
   *
   * The `AudioAttributes` overload is deprecated in the API 33 SDK in favour of
   * `VibrationAttributes`, which does not exist below 33 — hence the branch above.
   */
  @Suppress("DEPRECATION")
  private fun vibrateWithAttributes(
    device: Vibrator,
    effect: VibrationEffect,
    attributes: AudioAttributes
  ) {
    device.vibrate(effect, attributes)
  }

  private fun vibratorFor(context: Context): Vibrator? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)
        ?.defaultVibrator
    } else {
      legacyVibrator(context)
    }

  @Suppress("DEPRECATION")
  private fun legacyVibrator(context: Context): Vibrator? =
    context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator

  private fun isSilencedByPolicy(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
      return false
    }
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE)
      as? NotificationManager ?: return false
    return when (manager.currentInterruptionFilter) {
      NotificationManager.INTERRUPTION_FILTER_NONE,
      NotificationManager.INTERRUPTION_FILTER_ALARMS -> true
      else -> false
    }
  }
}
