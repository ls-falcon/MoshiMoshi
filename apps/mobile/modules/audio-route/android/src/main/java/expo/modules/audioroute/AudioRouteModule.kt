package expo.modules.audioroute

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Spec 008 RF-9/RF-10: the native earpiece/loudspeaker switch.
 *
 * The WebRTC leg owns the audio; this module only moves the communication route.
 * On API 31+ it selects the built-in speaker with `setCommunicationDevice`, which
 * also takes precedence over a connected Bluetooth headset, as the product
 * decision requires. Clearing the device returns to the platform default, which
 * is the headset again when one is connected.
 *
 * Older releases fall back to `isSpeakerphoneOn`; enabling the speaker stops
 * Bluetooth SCO first so the loudspeaker is not bypassed by an active headset.
 * The observed state is returned, never an assumed one, so the UI cannot claim a
 * route change that the platform refused.
 */
class AudioRouteModule : Module() {

  override fun definition() = ModuleDefinition {
    Name("AudioRoute")

    AsyncFunction("setSpeakerEnabled") { enabled: Boolean ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val audioManager =
        context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

      audioManager.mode = AudioManager.MODE_IN_COMMUNICATION

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        if (enabled) {
          val speaker = audioManager.availableCommunicationDevices.firstOrNull {
            it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
          }
          speaker != null && audioManager.setCommunicationDevice(speaker)
        } else {
          audioManager.clearCommunicationDevice()
          audioManager.communicationDevice?.type != AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
        }
      } else {
        if (enabled) {
          @Suppress("DEPRECATION")
          audioManager.stopBluetoothSco()
          @Suppress("DEPRECATION")
          audioManager.isBluetoothScoOn = false
        }
        @Suppress("DEPRECATION")
        audioManager.isSpeakerphoneOn = enabled
        @Suppress("DEPRECATION")
        audioManager.isSpeakerphoneOn == enabled
      }
    }
  }
}
