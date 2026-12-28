package expo.modules.ultrasonicaudio

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.util.Base64
import androidx.core.content.ContextCompat
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread
import kotlin.math.min

class UltrasonicAudioModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("UltrasonicAudio")

    AsyncFunction("hasAudioPermissionAsync") {
      ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
        PackageManager.PERMISSION_GRANTED
    }

    AsyncFunction("requestAudioPermissionAsync") { promise: Promise ->
      val permManager = appContext.permissions
      if (permManager == null) {
        promise.resolve(
          ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        )
        return@AsyncFunction
      }
      Permissions.askForPermissionsWithPermissionsManager(
        permManager,
        promise,
        Manifest.permission.RECORD_AUDIO
      )
    }

    AsyncFunction("recordPcmAsync") { durationMs: Int, promise: Promise ->
      if (
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) !=
          PackageManager.PERMISSION_GRANTED
      ) {
        promise.reject("E_MIC_PERMISSION", "Microphone permission is required.", null)
        return@AsyncFunction
      }

      val clampedMs = durationMs.coerceIn(400, 4000)

      thread(start = true) {
        var recorder: AudioRecord? = null
        try {
          val sampleRates = intArrayOf(48000, 44100)
          val audioSources = buildList {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
              add(MediaRecorder.AudioSource.UNPROCESSED)
            }
            add(MediaRecorder.AudioSource.VOICE_RECOGNITION)
            add(MediaRecorder.AudioSource.MIC)
          }

          var chosenRate = 48000
          var minBufBytes = 0

          outer@ for (rate in sampleRates) {
            val minBuf = AudioRecord.getMinBufferSize(
              rate,
              AudioFormat.CHANNEL_IN_MONO,
              AudioFormat.ENCODING_PCM_16BIT
            )
            if (minBuf <= 0) continue

            for (source in audioSources) {
              val candidate = AudioRecord(
                source,
                rate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 4
              )
              if (candidate.state == AudioRecord.STATE_INITIALIZED) {
                recorder = candidate
                chosenRate = rate
                minBufBytes = minBuf
                break@outer
              } else {
                candidate.release()
              }
            }
          }

          val activeRecorder = recorder
          if (activeRecorder == null) {
            promise.reject("E_AUDIO_INIT", "Unable to initialize raw PCM AudioRecord.", null)
            return@thread
          }

          val totalSamples = (chosenRate.toLong() * clampedMs / 1000L).toInt()
          val pcmShorts = ShortArray(totalSamples)
          val chunkSize = min(totalSamples, maxOf(minBufBytes / 2, 1024))
          val chunk = ShortArray(chunkSize)

          activeRecorder.startRecording()
          var offset = 0
          val deadlineMs = System.currentTimeMillis() + clampedMs + 800L

          while (offset < totalSamples && System.currentTimeMillis() < deadlineMs) {
            val toRead = min(chunk.size, totalSamples - offset)
            val read = activeRecorder.read(chunk, 0, toRead)
            if (read > 0) {
              System.arraycopy(chunk, 0, pcmShorts, offset, read)
              offset += read
            } else if (read < 0) {
              break
            }
          }

          try {
            activeRecorder.stop()
          } catch (_: IllegalStateException) {
            // Ignore if already stopped
          }

          val byteBuf = ByteBuffer.allocate(offset * 2).order(ByteOrder.LITTLE_ENDIAN)
          for (i in 0 until offset) {
            byteBuf.putShort(pcmShorts[i])
          }
          val pcmBase64 = Base64.encodeToString(byteBuf.array(), Base64.NO_WRAP)

          promise.resolve(
            mapOf(
              "sampleRate" to chosenRate,
              "pcmBase64" to pcmBase64
            )
          )
        } catch (t: Throwable) {
          promise.reject("E_AUDIO_CAPTURE", t.message ?: "PCM audio capture failed", t)
        } finally {
          recorder?.release()
        }
      }
    }
  }
}
